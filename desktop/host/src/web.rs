//! The web version: the app's web build served to browsers on this computer, as a client of the
//! desktop app's page (see `link`).
//!
//! The pages come from a listener of their own, on 127.0.0.1 only, rather than from the local API's.
//! That gives them an origin that nothing else is served from: files the agent wrote are previewed
//! from the local API's, and must not be able to read what the web version keeps. The port is fixed
//! (8791 unless taken), so a bookmark goes on working.
//!
//! What's served here is the app's code and no secret. To be let in, a browser opens a link with a
//! code (Settings → Desktop, or the tray icon) that works once, for ten minutes. It trades the code
//! for a key that it keeps, and the key for the local API's token each time the page loads.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::Router;
use serde::Serialize;

use crate::{auth, now_ms, ApiError, ApiResult, AppState, Shared};

pub const DEFAULT_WEB_PORT: u16 = 8791;
const CODE_MS: u64 = 10 * 60 * 1000;

/// Reads one of the web build's files by its URL path: its bytes and type.
pub type Assets = Arc<dyn Fn(&str) -> Option<(Vec<u8>, String)> + Send + Sync>;

/// Where the web version's pages come from.
pub enum Source {
    /// Files served by this host.
    Assets(Assets),
    /// A server of their own: the dev server, in development.
    Url(String),
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebStatus {
    /// The web version's address, once it's being served.
    pub url: Option<String>,
    pub error: Option<String>,
}

#[derive(Default)]
pub struct Web {
    pub status: Mutex<WebStatus>,
    /// Codes not used yet, and when each stops working.
    codes: Mutex<HashMap<String, u64>>,
}

/// The web build in a folder, as `expo export` writes it.
pub fn folder(dir: PathBuf) -> Assets {
    Arc::new(move |path| {
        let rel = path.trim_start_matches('/');
        if rel.is_empty() || rel.contains('\\') || rel.contains(':') || rel.split('/').any(|s| s == "..") {
            return None;
        }
        let bytes = std::fs::read(dir.join(rel)).ok()?;
        Some((bytes, mime_guess::from_path(rel).first_or_octet_stream().to_string()))
    })
}

/// Starts serving the web version.
pub async fn start(shared: &AppState, source: Source) {
    let status = match source {
        Source::Url(url) => WebStatus { url: Some(url.trim_end_matches('/').to_string()), error: None },
        Source::Assets(assets) => match listen(shared, assets).await {
            Ok(port) => WebStatus { url: Some(format!("http://127.0.0.1:{port}")), error: None },
            Err(e) => WebStatus { url: None, error: Some(e.to_string()) },
        },
    };
    *shared.web.status.lock().unwrap() = status;
}

async fn listen(shared: &AppState, assets: Assets) -> std::io::Result<u16> {
    let port = shared.state.read().await.web_port;
    let bind = |port| tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], port)));
    // Another program has the port: any free one will do, at the cost of old bookmarks.
    let listener = match bind(port).await {
        Ok(l) => l,
        Err(_) => bind(0).await?,
    };
    let port = listener.local_addr()?.port();
    let app = router(shared.clone(), assets);
    tokio::spawn(async move {
        if let Err(e) = axum::serve(listener, app).await {
            eprintln!("clanker-host: web version stopped: {e}");
        }
    });
    Ok(port)
}

fn router(shared: AppState, assets: Assets) -> Router {
    Router::new().fallback(page).with_state((shared, assets))
}

/// A file of the web build. Any path that isn't one is a screen of the app, which is always index.html.
async fn page(State((shared, assets)): State<(AppState, Assets)>, uri: Uri) -> Response {
    let path = percent_encoding::percent_decode_str(uri.path()).decode_utf8_lossy().into_owned();
    let built = path.starts_with("/_expo/") || path.starts_with("/assets/");
    let named = path.rsplit('/').next().unwrap_or("").contains('.');
    let mut res = if path == "/index.html" || !(built || named) {
        index(&shared, &assets)
    } else {
        file(&assets, &path, built)
    };
    let h = res.headers_mut();
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("frame-ancestors 'none'"));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    res
}

fn index(shared: &Shared, assets: &Assets) -> Response {
    let Some((bytes, _)) = assets("/index.html") else {
        return (StatusCode::NOT_FOUND, "This build of Clanker has no web version.").into_response();
    };
    // Where the page finds the local API, whose port changes with each launch.
    let port = shared.local_port.load(Ordering::Relaxed);
    let meta = format!(r#"<head><meta name="clanker-host" content="{port}">"#);
    let html = String::from_utf8_lossy(&bytes).replacen("<head>", &meta, 1);
    let headers = [(header::CONTENT_TYPE, "text/html; charset=utf-8"), (header::CACHE_CONTROL, "no-store")];
    (headers, html).into_response()
}

fn file(assets: &Assets, path: &str, built: bool) -> Response {
    match assets(path) {
        // Tauri answers with index.html for files it doesn't have.
        Some((bytes, mime)) if !mime.starts_with("text/html") => {
            // Built files have a hash of their contents in their name.
            let cache = if built { "public, max-age=31536000, immutable" } else { "no-cache" };
            ([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, cache.to_string())], bytes).into_response()
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

/// A link that lets the browser opening it in. The code goes after `#`, which browsers don't send.
pub fn link(shared: &Shared) -> ApiResult<String> {
    let status = shared.web.status.lock().unwrap().clone();
    let base = status
        .url
        .ok_or_else(|| ApiError::internal(status.error.unwrap_or_else(|| "The web version isn't running.".into())))?;
    let code = auth::random_hex(16);
    let now = now_ms();
    let mut codes = shared.web.codes.lock().unwrap();
    codes.retain(|_, until| *until > now);
    codes.insert(code.clone(), now + CODE_MS);
    Ok(format!("{base}/#clanker-web={}.{code}", shared.local_port.load(Ordering::Relaxed)))
}

/// Opens the web version in the default browser, already let in. Returns the link.
pub fn open(shared: &Shared) -> ApiResult<String> {
    let url = link(shared)?;
    open::that_detached(&url).map_err(|e| ApiError::internal(e.to_string()))?;
    Ok(url)
}

/// Whether the request has the key a browser got when it was let in, or a code that's still good,
/// which is used up by this.
pub async fn admits(shared: &Shared, headers: &HeaderMap) -> bool {
    let given = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if let Some(key) = given("x-clanker-web-key") {
        let saved = shared.state.read().await.web_key.clone();
        if !saved.is_empty() && auth::same_secret(key, &saved) {
            return true;
        }
    }
    let Some(code) = given("x-clanker-web-code") else { return false };
    shared.web.codes.lock().unwrap().remove(code).is_some_and(|until| until > now_ms())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn host(name: &str) -> (crate::Host, PathBuf) {
        let dir = std::env::temp_dir().join(format!("clanker-web-{name}-{}", auth::random_hex(6)));
        let dist = dir.join("dist");
        std::fs::create_dir_all(dist.join("_expo")).unwrap();
        std::fs::write(dist.join("index.html"), "<html><head></head>app</html>").unwrap();
        std::fs::write(dist.join("_expo/a.js"), "js").unwrap();
        std::fs::write(dir.join("secret.txt"), "secret").unwrap();
        let host = crate::start(crate::HostOptions {
            data_dir: dir.join("data"),
            cache_dir: dir.join("cache"),
            default_name: "Test".into(),
            secret_service: "Clanker Test".into(),
            local_port: 0,
            local_token: None,
        })
        .await
        .unwrap();
        // Any free port, so tests don't meet a running app.
        host.shared.state.write().await.web_port = 0;
        start(&host.shared, Source::Assets(folder(dist))).await;
        (host, dir)
    }

    #[tokio::test]
    async fn sync_files_have_a_separate_authenticated_origin() {
        let (host, dir) = host("sync").await;
        assert_ne!(host.shared.sync_port, host.local_port());
        let base = format!("http://127.0.0.1:{}/local", host.shared.sync_port);
        let client = reqwest::Client::new();
        let path = crate::paths::to_uri(&dir.join("secret.txt"), false);
        let read = || client.get(format!("{base}/fs/read")).query(&[("path", &path)]);
        assert_eq!(read().send().await.unwrap().status(), 401);
        let res = read().header("x-clanker-local", host.local_token()).send().await.unwrap();
        assert_eq!(res.text().await.unwrap(), "secret");
        assert_eq!(client.post(format!("{base}/proxy")).send().await.unwrap().status(), 404);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn computer_use_and_requests_have_origins_of_their_own() {
        let (host, dir) = host("lanes").await;
        let s = &host.shared;
        let ports = std::collections::HashSet::from([host.local_port(), s.sync_port, s.computer_port, s.proxy_port, s.devices_port]);
        assert_eq!(ports.len(), 5);
        let client = reqwest::Client::new();
        let url = |port: u16, path: &str| format!("http://127.0.0.1:{port}/local/{path}");
        for port in [host.local_port(), s.computer_port] {
            assert_eq!(client.get(url(port, "computer/status")).send().await.unwrap().status(), 401);
            let ok = client.get(url(port, "computer/status")).header("x-clanker-local", host.local_token()).send().await.unwrap();
            assert_eq!(ok.status(), 200);
        }
        for port in [host.local_port(), s.proxy_port, s.devices_port] {
            assert_eq!(client.post(url(port, "proxy")).send().await.unwrap().status(), 401);
        }
        // Nothing but its own routes on each.
        assert_eq!(client.post(url(s.computer_port, "proxy")).send().await.unwrap().status(), 404);
        assert_eq!(client.get(url(s.proxy_port, "computer/status")).send().await.unwrap().status(), 404);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn serves_the_app_and_nothing_else() {
        let (host, dir) = host("serve").await;
        let base = host.shared.web.status.lock().unwrap().url.clone().unwrap();
        let get = |path: &str| {
            let url = format!("{base}{path}");
            async move {
                let r = reqwest::get(url).await.unwrap();
                (r.status().as_u16(), r.text().await.unwrap())
            }
        };
        let meta = format!(r#"<meta name="clanker-host" content="{}">"#, host.local_port());
        assert!(get("/").await.1.contains(&meta));
        assert!(get("/settings/general").await.1.contains(&meta));
        assert_eq!(get("/_expo/a.js").await, (200, "js".into()));
        assert_eq!(get("/_expo/missing.js").await.0, 404);
        assert_eq!(get("/%2e%2e/secret.txt").await.0, 404);
        assert_eq!(get("/..%5csecret.txt").await.0, 404);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_code_works_once_and_the_key_after_it() {
        let (host, dir) = host("admit").await;
        let api = format!("http://127.0.0.1:{}/local/web/session", host.local_port());
        let session = |name: &'static str, value: String| {
            let api = api.clone();
            async move { reqwest::Client::new().post(api).header(name, value).send().await.unwrap() }
        };
        assert_eq!(reqwest::Client::new().post(&api).send().await.unwrap().status(), 401);
        assert_eq!(session("x-clanker-web-code", "nope".into()).await.status(), 401);
        assert_eq!(session("x-clanker-web-key", String::new()).await.status(), 401);

        let link = link(&host.shared).unwrap();
        let code = link.rsplit('.').next().unwrap().to_string();
        let first = session("x-clanker-web-code", code.clone()).await;
        assert_eq!(first.status(), 200);
        let first: serde_json::Value = serde_json::from_str(&first.text().await.unwrap()).unwrap();
        assert_eq!(first["token"], host.local_token());
        assert_eq!(first["syncPort"], host.shared.sync_port);
        assert_eq!(session("x-clanker-web-code", code).await.status(), 401);
        assert_eq!(session("x-clanker-web-key", first["webKey"].as_str().unwrap().into()).await.status(), 200);
        let _ = std::fs::remove_dir_all(dir);
    }
}
