//! Clanker's device host.
//!
//! One HTTP server with two faces:
//!
//! - **Local API** (`/local/*`), on 127.0.0.1 only, guarded by a random per-launch token. The
//!   desktop app's web UI uses it for what a phone gets from native modules: files (the web build's
//!   `expo-file-system`), secrets, the shell, file pickers, opening links. Sync file calls come in as
//!   synchronous XHRs, which is why this is HTTP rather than Tauri IPC (that is async only).
//! - **Device API** (`/v1/*`), on the LAN once a device is paired, for paired devices. Each
//!   request is HMAC-signed with that peer's token, in the same scheme as Clanker's remote bridge
//!   (see `auth`). Peers reach only the folders the user shared, if the user gave them full access.
//!
//! Requests for the app itself (pairing, syncing, running a chat here) are forwarded to the web UI over a
//! long-poll channel (`rpc`), so that logic stays in the shared TypeScript.

pub mod anywhere;
pub mod auth;
pub mod computer;
pub mod device;
pub mod exec;
pub mod fsops;
pub mod link;
pub mod local;
pub mod mdns;
pub mod nemotron;
pub mod oauth;
pub mod openwith;
pub mod pairing;
pub mod paths;
pub mod rpc;
pub mod scratch;
pub mod search;
pub mod secrets;
pub mod speech;
pub mod state;
pub mod terminal;
pub mod transfer;
pub mod web;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use axum::http::{HeaderName, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use tokio::sync::{oneshot, Mutex, RwLock};
use tower_http::cors::{AllowOrigin, CorsLayer};

pub use state::{Folder, HostState, OnClose, Peer, Permission, StartIn};

/// Where the host keeps its state, and what it is attached to.
#[derive(Clone, Debug)]
pub struct HostOptions {
    /// App data folder: `Paths.document` of the web build, and the host's own `host/` state.
    pub data_dir: PathBuf,
    /// `Paths.cache` of the web build.
    pub cache_dir: PathBuf,
    /// Name for the device when it has none yet (usually the computer's name).
    pub default_name: String,
    /// Keychain service the web build's secrets go under.
    pub secret_service: String,
    /// Fixed loopback port for the local API, or 0 for any free one.
    pub local_port: u16,
    /// Fixed local token, or None for a random one (the headless host prints it).
    pub local_token: Option<String>,
}

pub struct Shared {
    pub opts: HostOptions,
    pub local_token: String,
    /// Grants only reading files (`/local/fs/read`), for URLs the web view puts in <img> tags.
    pub read_token: String,
    /// Folders pages may load from (`/local/files/<scope>/...`), each under its own random id.
    pub scopes: std::sync::Mutex<std::collections::HashMap<String, PathBuf>>,
    pub local_port: std::sync::atomic::AtomicU16,
    pub sync_port: u16,
    /// Separate origins (connection pools) for computer use, web requests and calls to paired devices.
    pub computer_port: u16,
    pub proxy_port: u16,
    pub devices_port: u16,
    pub state: RwLock<HostState>,
    pub replay: Mutex<auth::ReplayCache>,
    pub exec: exec::Processes,
    /// The workbench's interactive terminals.
    pub terminals: terminal::Terminals,
    /// On-device dictation: microphone capture and local speech models.
    pub speech: Arc<speech::Speech>,
    /// Computer use: screen capture, synthetic input and UI Automation.
    pub computer: Arc<computer::Computer>,
    /// Plugin sign-ins waiting for the system browser to bring their code back (see `oauth`).
    pub oauth: oauth::Registry,
    /// The user's own WhatsApp, once they linked it.
    pub whatsapp: Arc<clanker_whatsapp::WhatsApp>,
    pub rpc: rpc::Rpc,
    /// Joins the web version's pages to the desktop app's.
    pub link: Arc<link::Link>,
    pub web: web::Web,
    pub tickets: Mutex<transfer::Tickets>,
    /// The pairing code this host made itself (see `pairing`), without the app.
    pub code: Mutex<Option<pairing::Code>>,
    /// How many requests to pair may wait for the app at a time.
    pub pairing: tokio::sync::Semaphore,
    pub discovery: mdns::Discovery,
    pub anywhere: anywhere::Anywhere,
    lan: Mutex<Option<LanHandle>>,
    pub lan_status: RwLock<LanStatus>,
}

struct LanHandle {
    stop: oneshot::Sender<()>,
}

/// Whether the device API is listening on the LAN, and if not, why.
#[derive(Clone, Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanStatus {
    pub listening: bool,
    pub port: u16,
    pub error: Option<String>,
}

pub type AppState = Arc<Shared>;

/// A running host.
pub struct Host {
    pub shared: AppState,
}

impl Host {
    pub fn local_port(&self) -> u16 {
        self.shared.local_port.load(std::sync::atomic::Ordering::Relaxed)
    }
    pub fn local_token(&self) -> &str {
        &self.shared.local_token
    }
    pub fn read_token(&self) -> &str {
        &self.shared.read_token
    }
    pub async fn device_id(&self) -> String {
        self.shared.state.read().await.device_id.clone()
    }
}

/// Starts the local API, and the device API too when sharing is on.
pub async fn start(opts: HostOptions) -> anyhow::Result<Host> {
    std::fs::create_dir_all(&opts.data_dir)?;
    std::fs::create_dir_all(&opts.cache_dir)?;
    let state = HostState::load_or_create(&opts.data_dir, &opts.default_name)?;
    let local_token = opts.local_token.clone().unwrap_or_else(|| auth::random_hex(32));
    // WebView2 limits HTTP/1 connections per origin. A synchronous file request queued
    // behind six streams blocks the entire UI until one finishes. Reserve a loopback
    // origin for these calls; keep the original routes for async and older clients.
    // The same limit made computer actions wait up to 8 seconds behind probes of paired devices
    // that are away, so computer use, web requests and device calls each get their own as well.
    let loopback = || tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)));
    let sync = loopback().await?;
    let computer = loopback().await?;
    let proxy = loopback().await?;
    let devices = loopback().await?;
    let shared = Arc::new(Shared {
        sync_port: sync.local_addr()?.port(),
        computer_port: computer.local_addr()?.port(),
        proxy_port: proxy.local_addr()?.port(),
        devices_port: devices.local_addr()?.port(),
        local_token,
        read_token: auth::random_hex(24),
        scopes: Default::default(),
        local_port: Default::default(),
        state: RwLock::new(state),
        replay: Mutex::new(auth::ReplayCache::default()),
        exec: exec::Processes::default(),
        terminals: terminal::Terminals::new(&opts.data_dir),
        speech: speech::Speech::new(&opts.data_dir),
        computer: computer::Computer::new(),
        oauth: Default::default(),
        whatsapp: clanker_whatsapp::WhatsApp::new(&opts.data_dir),
        rpc: rpc::Rpc::default(),
        link: Default::default(),
        web: Default::default(),
        tickets: Mutex::new(transfer::Tickets::default()),
        code: Mutex::new(None),
        pairing: tokio::sync::Semaphore::new(4),
        discovery: mdns::Discovery::default(),
        anywhere: Default::default(),
        lan: Mutex::new(None),
        lan_status: RwLock::new(LanStatus::default()),
        opts,
    });

    let app = local::router(shared.clone())
        .merge(device::router(shared.clone()))
        .layer(cors());
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], shared.opts.local_port))).await?;
    shared
        .local_port
        .store(listener.local_addr()?.port(), std::sync::atomic::Ordering::Relaxed);
    tokio::spawn(async move {
        if let Err(e) = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await {
            eprintln!("clanker-host: local API stopped: {e}");
        }
    });

    let lanes = [
        ("synchronous file", sync, local::file_router()),
        ("computer", computer, local::computer_router()),
        ("web request", proxy, local::proxy_router()),
        ("device request", devices, local::proxy_router()),
    ];
    for (name, listener, router) in lanes {
        let app = router.with_state(shared.clone()).layer(cors());
        tokio::spawn(async move {
            if let Err(e) = axum::serve(listener, app).await {
                eprintln!("clanker-host: {name} API stopped: {e}");
            }
        });
    }
    scratch::start(&shared.opts.cache_dir);
    shared.whatsapp.resume();
    restart_lan(&shared).await;
    Ok(Host { shared })
}

/// (Re)starts or stops the LAN listener to match the saved settings.
pub async fn restart_lan(shared: &AppState) {
    let mut lan = shared.lan.lock().await;
    shared.anywhere.stop().await;
    if let Some(handle) = lan.take() {
        let _ = handle.stop.send(());
        shared.discovery.stop();
    }
    let (enabled, port, device_id) = {
        let s = shared.state.read().await;
        (s.lan_enabled, s.lan_port, s.device_id.clone())
    };
    if !enabled {
        *shared.lan_status.write().await = LanStatus { listening: false, port, error: None };
        return;
    }
    // A listener being stopped may still hold the port for a moment.
    let mut bound = None;
    let mut last_error = None;
    for _ in 0..10 {
        match tokio::net::TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], port))).await {
            Ok(l) => {
                bound = Some(l);
                break;
            }
            Err(e) => {
                last_error = Some(e.to_string());
                tokio::time::sleep(std::time::Duration::from_millis(150)).await;
            }
        }
    }
    let Some(listener) = bound else {
        *shared.lan_status.write().await = LanStatus {
            listening: false,
            port,
            error: Some(format!("Couldn't listen on port {port}: {}", last_error.unwrap_or_default())),
        };
        return;
    };
    let (stop, stopped) = oneshot::channel::<()>();
    let app = device::router(shared.clone()).layer(cors());
    tokio::spawn(async move {
        let serve = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
            .with_graceful_shutdown(async {
                let _ = stopped.await;
            });
        if let Err(e) = serve.await {
            eprintln!("clanker-host: device API stopped: {e}");
        }
    });
    *lan = Some(LanHandle { stop });
    shared.discovery.start(&device_id, port, &pairing::lan_addresses());
    *shared.lan_status.write().await = LanStatus { listening: true, port, error: None };
    anywhere::restart(shared).await;
}

/// Every route checks its own token or signature, so any origin may call (the desktop UI's origin
/// differs between `expo start` and a release build, and other desktops call the device API).
fn cors() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(AllowOrigin::mirror_request())
        .allow_methods([Method::GET, Method::POST, Method::PUT, Method::DELETE, Method::OPTIONS])
        .allow_headers(tower_http::cors::Any)
        .expose_headers([
            HeaderName::from_static("x-clanker-response-signature"),
            HeaderName::from_static("x-clanker-time"),
            HeaderName::from_static("x-clanker-auth"),
            HeaderName::from_static("x-clanker-error"),
            HeaderName::from_static("x-clanker-size"),
            HeaderName::from_static("x-clanker-mtime"),
            HeaderName::from_static("x-clanker-proxy-headers"),
            HeaderName::from_static("x-clanker-replay"),
        ])
        .max_age(std::time::Duration::from_secs(600))
}

/// An error answered as `{ "error": message }`.
#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
    pub headers: Vec<(HeaderName, HeaderValue)>,
}

impl ApiError {
    pub fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self { status, message: message.into(), headers: vec![] }
    }
    pub fn bad(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }
    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, message)
    }
    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, message)
    }
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, message)
    }
}

impl From<std::io::Error> for ApiError {
    fn from(e: std::io::Error) -> Self {
        let status = match e.kind() {
            std::io::ErrorKind::NotFound => StatusCode::NOT_FOUND,
            std::io::ErrorKind::PermissionDenied => StatusCode::FORBIDDEN,
            std::io::ErrorKind::AlreadyExists => StatusCode::CONFLICT,
            _ => StatusCode::INTERNAL_SERVER_ERROR,
        };
        Self::new(status, e.to_string())
    }
}

impl From<clanker_whatsapp::Error> for ApiError {
    fn from(e: clanker_whatsapp::Error) -> Self {
        Self::new(StatusCode::from_u16(e.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR), e.message)
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(e: anyhow::Error) -> Self {
        Self::internal(e.to_string())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut res = (self.status, Json(serde_json::json!({ "error": self.message }))).into_response();
        for (k, v) in self.headers {
            res.headers_mut().insert(k, v);
        }
        res
    }
}

pub type ApiResult<T> = Result<T, ApiError>;

/// Milliseconds since the Unix epoch.
pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
