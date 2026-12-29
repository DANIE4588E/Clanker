//! The local API (`/local/*`): what the desktop app's own web UI uses in place of a phone's native
//! modules. Loopback only, and every request carries the per-launch token, in `X-Clanker-Local` or,
//! where a header can't be set (an <img>), the `t` query parameter.

use std::path::PathBuf;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocketUpgrade};
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::{HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;

use crate::device::{fs_dispatch, send_file_ranged, PathQuery};
use crate::paths::Access;
use crate::link::LinkError;
use crate::state::{Folder, OnClose, Peer, Permission, StartIn};
use crate::{auth, exec, fsops, now_ms, oauth, pairing, restart_lan, rpc, secrets, web, whatsapp, ApiError, ApiResult, AppState, Shared};

pub(crate) fn file_router() -> Router<AppState> {
    Router::new()
        .route("/local/fs/read", get(read))
        .route("/local/files/scope", post(scope))
        .route("/local/fs/write", put(write))
        .route("/local/fs/save", put(save))
        .route("/local/fs/{op}", post(fs_json))
        .layer(axum::extract::DefaultBodyLimit::max(512 * 1024 * 1024))
}

pub(crate) fn computer_router() -> Router<AppState> {
    Router::new()
        .route("/local/computer/status", get(computer_status))
        .route("/local/computer/windows", get(computer_windows))
        .route("/local/computer/session", post(computer_session))
        .route("/local/computer/observe", post(computer_observe))
        .route("/local/computer/frame", post(computer_frame))
        .route("/local/computer/act", post(computer_act))
        .route("/local/computer/caption", post(computer_caption))
        .route("/local/computer/stop", post(computer_stop))
        .route("/local/computer/resume", post(computer_resume))
        .route("/local/computer/state", get(computer_state))
        .route("/local/computer/events", get(computer_events))
        .route("/local/computer/permission/open", post(computer_permission_open))
        .route("/local/computer/orb", get(computer_orb))
        .route("/local/computer/ui", post(computer_ui))
        .route("/local/computer/command", post(computer_command))
}

pub(crate) fn proxy_router() -> Router<AppState> {
    Router::new()
        .route("/local/proxy", post(proxy))
        .layer(axum::extract::DefaultBodyLimit::max(512 * 1024 * 1024))
}

pub fn router(shared: AppState) -> Router {
    file_router()
        .merge(computer_router())
        .merge(proxy_router())
        .route("/local/ping", get(ping))
        .route("/local/files/{scope}/{*rest}", get(scoped_file))
        .route("/local/download", post(download))
        .route("/local/image/info", post(image_info))
        .route("/local/image/convert", post(image_convert))
        .route("/local/secrets/{op}", post(secret))
        .route("/local/exec", post(run))
        .route("/local/exec/socket", get(run_socket))
        .route("/local/exec/kill", post(kill))
        .route("/local/exec/peek", post(peek))
        .route("/local/term/shells", get(term_shells))
        .route("/local/term/list", get(term_list))
        .route("/local/term/open", post(term_open))
        .route("/local/term/{id}/socket", get(term_socket))
        .route("/local/term/{id}/close", post(term_close))
        .route("/local/speech/status", get(speech_status))
        .route("/local/speech/models/install", post(speech_install))
        .route("/local/speech/models/delete", post(speech_delete))
        .route("/local/speech/record/start", post(speech_record_start))
        .route("/local/speech/record/poll", post(speech_record_poll))
        .route("/local/speech/record/stop", post(speech_record_stop))
        .route("/local/speech/record/cancel", post(speech_record_cancel))
        .route("/local/speech/transcribe", post(speech_transcribe))
        .route("/local/whatsapp/status", get(whatsapp_status))
        .route("/local/whatsapp/link", post(whatsapp_link))
        .route("/local/whatsapp/cancel", post(whatsapp_cancel))
        .route("/local/whatsapp/unlink", post(whatsapp_unlink))
        .route("/local/whatsapp/chats", post(whatsapp_chats))
        .route("/local/whatsapp/messages", post(whatsapp_messages))
        .route("/local/whatsapp/search", post(whatsapp_search))
        .route("/local/whatsapp/unanswered", post(whatsapp_unanswered))
        .route("/local/whatsapp/spoken", post(whatsapp_spoken))
        .route("/local/whatsapp/picture", post(whatsapp_picture))
        .route("/local/whatsapp/open", post(whatsapp_open))
        .route("/local/whatsapp/send", post(whatsapp_send))
        .route("/local/whatsapp/attachment", post(whatsapp_send))
        .route("/local/host", get(host))
        .route("/local/host/settings", post(settings))
        .route("/local/host/peers", get(peers).post(set_peers))
        .route("/local/host/found", get(found))
        .route("/local/host/anywhere", get(anywhere_view).post(set_anywhere))
        .route("/local/dialog", post(dialog))
        .route("/local/clipboard/files", post(clipboard_files))
        .route("/local/open", post(open_target))
        .route("/local/openwith/{op}", post(open_with))
        .route("/local/rpc/next", get(rpc_next))
        .route("/local/rpc/reply", post(rpc_reply))
        .route("/local/link/engine", get(link_engine))
        .route("/local/link/join", post(link_join))
        .route("/local/link/client/{id}/socket", get(link_socket))
        .route("/local/link/client/{id}/drain", get(link_drain))
        .route("/local/link/client/{id}/send", post(link_send))
        .route("/local/link/client/{id}/call", post(link_call))
        .route("/local/web/session", post(web_session))
        .route("/local/web/link", post(web_link))
        .route("/local/oauth/begin", post(oauth::begin))
        .route("/local/oauth/wait", post(oauth::wait))
        .route("/local/oauth/cancel", post(oauth::cancel))
        .layer(axum::extract::DefaultBodyLimit::max(512 * 1024 * 1024))
        .with_state(shared)
}

fn given_token(headers: &HeaderMap, uri: &Uri) -> Option<String> {
    headers
        .get("x-clanker-local")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .or_else(|| {
            uri.query().and_then(|q| {
                q.split('&')
                    .find_map(|kv| kv.strip_prefix("t=").map(|v| percent_encoding::percent_decode_str(v).decode_utf8_lossy().into_owned()))
            })
        })
}

/// The full token, or for reading files only, the read token.
fn check_read(s: &Shared, headers: &HeaderMap, uri: &Uri) -> ApiResult<()> {
    match given_token(headers, uri) {
        Some(t) if auth::same_secret(&t, &s.local_token) || auth::same_secret(&t, &s.read_token) => Ok(()),
        _ => Err(ApiError::new(StatusCode::UNAUTHORIZED, "Missing or wrong local token.")),
    }
}

pub(crate) fn check(s: &Shared, headers: &HeaderMap, uri: &Uri) -> ApiResult<()> {
    let given = headers
        .get("x-clanker-local")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .or_else(|| {
            uri.query().and_then(|q| {
                q.split('&')
                    .find_map(|kv| kv.strip_prefix("t=").map(|v| percent_encoding::percent_decode_str(v).decode_utf8_lossy().into_owned()))
            })
        });
    match given {
        Some(t) if auth::same_secret(&t, &s.local_token) => Ok(()),
        _ => Err(ApiError::new(StatusCode::UNAUTHORIZED, "Missing or wrong local token.")),
    }
}

fn home() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
}

fn self_access() -> Access {
    Access::unrestricted(home())
}

fn parse<T: for<'de> Deserialize<'de>>(body: &[u8]) -> ApiResult<T> {
    serde_json::from_slice(if body.is_empty() { b"{}" } else { body }).map_err(|e| ApiError::bad(format!("Bad request body: {e}")))
}

async fn ping(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    Ok(Json(about(&s).await))
}

/// What the page needs to know before it can start.
async fn about(s: &Shared) -> Value {
    let st = s.state.read().await;
    json!({
        "ok": true,
        "readToken": s.read_token,
        "syncPort": s.sync_port,
        "computerPort": s.computer_port,
        "proxyPort": s.proxy_port,
        "devicesPort": s.devices_port,
        "deviceId": st.device_id,
        "name": st.name,
        "os": std::env::consts::OS,
        "shell": exec::shell_name(),
        "home": home().to_string_lossy(),
        "dataDir": s.opts.data_dir.to_string_lossy(),
        "cacheDir": s.opts.cache_dir.to_string_lossy(),
    })
}

async fn read(State(s): State<AppState>, Query(q): Query<PathQuery>, headers: HeaderMap, uri: Uri) -> ApiResult<Response> {
    check_read(&s, &headers, &uri)?;
    send_file_ranged(self_access().resolve(&q.path)?, &headers).await
}

async fn write(State(s): State<AppState>, Query(q): Query<PathQuery>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let path = self_access().resolve(&q.path)?;
    let bytes = body.len();
    tokio::task::spawn_blocking(move || fsops::write(&path, &body, q.append.as_deref() == Some("1")))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))??;
    Ok(Json(json!({ "bytes": bytes })))
}

/// The newest save of each file, as the page that sent it and its number there. Held while one is
/// written, so they land one at a time.
static SAVED: std::sync::Mutex<std::collections::BTreeMap<PathBuf, (String, u64)>> = std::sync::Mutex::new(std::collections::BTreeMap::new());

/// Writes a file of the app's own stores, or with `X-Clanker-Gone` deletes it. The page sends these in
/// the background and numbers them, and may send one again while the first try is still on its way:
/// one that isn't newer than what that page last saved there changes nothing, so an old copy never
/// replaces a newer one. The path is in a header, which spares each one a preflight request.
async fn save(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let given = |name: &str| headers.get(name).and_then(|v| v.to_str().ok()).ok_or_else(|| ApiError::bad(format!("Missing {name}.")));
    let path = self_access().resolve(&percent_encoding::percent_decode_str(given("x-clanker-path")?).decode_utf8_lossy())?;
    let (page, number) = given("x-clanker-save")?.split_once('.').ok_or_else(|| ApiError::bad("Bad save number."))?;
    let (page, number) = (page.to_string(), number.parse::<u64>().map_err(|_| ApiError::bad("Bad save number."))?);
    let gone = headers.contains_key("x-clanker-gone");
    tokio::task::spawn_blocking(move || {
        let mut saved = SAVED.lock().unwrap_or_else(|e| e.into_inner());
        if saved.get(&path).is_some_and(|(by, last)| *by == page && number <= *last) {
            return Ok(());
        }
        if !gone {
            fsops::write(&path, &body, false)?;
        } else if path.exists() {
            fsops::remove(&path)?;
        }
        saved.insert(path, (page, number));
        Ok::<(), ApiError>(())
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))??;
    Ok(Json(json!({ "ok": true })))
}

async fn fs_json(State(s): State<AppState>, UrlPath(op): UrlPath<String>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    Ok(Json(fs_dispatch(&self_access(), &op, &body).await?))
}

/// `File.downloadFileAsync`: fetches a URL into a file.
async fn download(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    #[derive(Deserialize)]
    struct D {
        url: String,
        path: String,
        #[serde(default)]
        headers: std::collections::HashMap<String, String>,
    }
    let d: D = parse(&body)?;
    let path = self_access().resolve(&d.path)?;
    let client = reqwest::Client::new();
    let mut req = client.get(&d.url);
    for (k, v) in &d.headers {
        req = req.header(k, v);
    }
    let res = req.send().await.map_err(|e| ApiError::new(StatusCode::BAD_GATEWAY, e.to_string()))?;
    if !res.status().is_success() {
        return Err(ApiError::new(StatusCode::BAD_GATEWAY, format!("Download failed: HTTP {}", res.status())));
    }
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let tmp = path.with_extension("clanker-download");
    let mut file = tokio::fs::File::create(&tmp).await?;
    let mut stream = res.bytes_stream();
    let mut total = 0u64;
    while let Some(chunk) = stream.try_next().await.map_err(|e| ApiError::new(StatusCode::BAD_GATEWAY, e.to_string()))? {
        total += chunk.len() as u64;
        file.write_all(&chunk).await?;
    }
    file.flush().await?;
    drop(file);
    let _ = tokio::fs::remove_file(&path).await;
    tokio::fs::rename(&tmp, &path).await?;
    Ok(Json(json!({ "bytes": total })))
}

fn proxy_client() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            // Only when the page sets none: some APIs (GitHub's) refuse a request without one.
            .user_agent(concat!("Clanker/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(30))
            .build()
            .unwrap_or_default()
    })
}

/// An error with its causes ("error sending request: dns error: no such host"), not just the top one.
fn error_chain(e: &dyn std::error::Error) -> String {
    let mut text = e.to_string();
    let mut source = e.source();
    while let Some(cause) = source {
        text.push_str(": ");
        text.push_str(&cause.to_string());
        source = cause.source();
    }
    text
}

/// Makes a web request for the page. A phone app may call any server, but a web page only servers
/// that allow its origin (CORS), and several the app needs don't: chatgpt.com (Codex chat, models
/// and usage), Claude's usage endpoint, Google's Cloud Code. So on desktop, fetch
/// (src/platform/init.web.ts) sends requests for other sites here and the host makes them, as a
/// phone would. That also lets through headers a browser drops, such as User-Agent.
///
/// The target comes in `X-Clanker-Url` and `X-Clanker-Method`, its headers in `X-Clanker-Headers`
/// (JSON `[name, value]` pairs), each percent-encoded; the body is the request's own. The reply
/// streams back with the target's status, and its headers packed the same way into
/// `X-Clanker-Proxy-Headers`, since a page can read only a few headers of a cross-origin reply.
async fn proxy(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Response> {
    check(&s, &headers, &uri)?;
    let field = |name: &str| -> ApiResult<String> {
        let raw = headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| ApiError::bad(format!("Missing {name}.")))?;
        percent_encoding::percent_decode_str(raw)
            .decode_utf8()
            .map(|v| v.into_owned())
            .map_err(|_| ApiError::bad(format!("Bad {name}.")))
    };
    let url = reqwest::Url::parse(&field("x-clanker-url")?).map_err(|e| ApiError::bad(format!("Bad URL: {e}")))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(ApiError::bad("Only http and https URLs can be fetched."));
    }
    let method = reqwest::Method::from_bytes(field("x-clanker-method")?.as_bytes()).map_err(|_| ApiError::bad("Bad method."))?;
    let pairs: Vec<(String, String)> =
        serde_json::from_str(&field("x-clanker-headers")?).map_err(|_| ApiError::bad("Bad headers."))?;

    let mut req = proxy_client().request(method, url);
    for (name, value) in &pairs {
        // The connection sets these itself. Accept-Encoding too: this reqwest doesn't decompress,
        // so a compressed reply would reach the page as bytes it can't read.
        let skip = matches!(
            name.to_ascii_lowercase().as_str(),
            "host" | "content-length" | "connection" | "keep-alive" | "transfer-encoding" | "te" | "upgrade" | "accept-encoding"
        );
        if skip {
            continue;
        }
        // Header values are bytes, which fetch gives as one character per byte (Latin-1).
        let bytes: Option<Vec<u8>> = value.chars().map(|c| u8::try_from(u32::from(c)).ok()).collect();
        let header = axum::http::HeaderName::from_bytes(name.as_bytes())
            .ok()
            .zip(bytes.and_then(|b| axum::http::HeaderValue::from_bytes(&b).ok()));
        let Some((name, value)) = header else {
            return Err(ApiError::bad(format!("Bad header {name}.")));
        };
        req = req.header(name, value);
    }
    if !body.is_empty() {
        req = req.body(body);
    }
    let res = req.send().await.map_err(|e| ApiError::new(StatusCode::BAD_GATEWAY, error_chain(&e)))?;

    let status = res.status();
    let packed = {
        let list: Vec<(&str, String)> = res
            .headers()
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_bytes().iter().map(|&b| char::from(b)).collect::<String>()))
            .collect();
        let json = serde_json::to_string(&list).unwrap_or_else(|_| "[]".into());
        percent_encoding::utf8_percent_encode(&json, percent_encoding::NON_ALPHANUMERIC).to_string()
    };
    let packed = axum::http::HeaderValue::from_str(&packed).map_err(|e| ApiError::new(StatusCode::BAD_GATEWAY, e.to_string()))?;
    let mut out = Response::new(axum::body::Body::from_stream(res.bytes_stream()));
    *out.status_mut() = status;
    out.headers_mut().insert("x-clanker-proxy-headers", packed);
    Ok(out)
}

async fn secret(State(s): State<AppState>, UrlPath(op): UrlPath<String>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    #[derive(Deserialize)]
    struct K {
        key: String,
        #[serde(default)]
        value: Option<String>,
    }
    let k: K = parse(&body)?;
    let service = s.opts.secret_service.clone();
    let result = tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        Ok(match op.as_str() {
            "get" => json!({ "value": secrets::get(&service, &k.key)? }),
            "set" => {
                secrets::set(&service, &k.key, k.value.as_deref().unwrap_or(""))?;
                json!({ "ok": true })
            }
            "delete" => {
                secrets::delete(&service, &k.key)?;
                json!({ "ok": true })
            }
            _ => anyhow::bail!("Unknown secrets operation."),
        })
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))??;
    Ok(Json(result))
}

async fn run_command(s: &Shared, body: &[u8]) -> ApiResult<Value> {
    let req: exec::ExecRequest = parse(body)?;
    let cwd = self_access().resolve(&req.cwd)?;
    if !cwd.is_dir() {
        return Err(ApiError::not_found(format!("No such folder: {}", cwd.display())));
    }
    Ok(json!(s.exec.run(req, &cwd).await?))
}

async fn run(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    Ok(Json(run_command(&s, &body).await?))
}

/// `run` over a socket: the request as the first message, `{ ok }` or `{ error, status }` back. A
/// command holds its request for as long as it runs, and a web view has six connections in all, so
/// a few agents' commands as plain requests left everything else waiting on them. A socket that
/// closes early ends the command, as a dropped request does.
async fn run_socket(State(s): State<AppState>, headers: HeaderMap, uri: Uri, ws: WebSocketUpgrade) -> ApiResult<Response> {
    check(&s, &headers, &uri)?;
    Ok(ws.on_upgrade(move |mut socket| async move {
        let Some(Ok(Message::Text(body))) = socket.recv().await else { return };
        let result = tokio::select! {
            r = run_command(&s, body.as_bytes()) => r,
            _ = async { while let Some(Ok(m)) = socket.recv().await { if matches!(m, Message::Close(_)) { break } } } => return,
        };
        let reply = match result {
            Ok(v) => json!({ "ok": v }),
            Err(e) => json!({ "error": e.message, "status": e.status.as_u16() }),
        };
        let _ = socket.send(Message::Text(reply.to_string().into())).await;
        let _ = socket.send(Message::Close(None)).await;
    }))
}

async fn kill(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    #[derive(Deserialize)]
    struct K {
        id: String,
    }
    let k: K = parse(&body)?;
    Ok(Json(json!({ "killed": s.exec.kill(&k.id) })))
}

/// The latest output of a command still running: `{ peek }`, null once it has ended.
async fn peek(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    #[derive(Deserialize)]
    struct P {
        id: String,
    }
    let p: P = parse(&body)?;
    Ok(Json(json!({ "peek": s.exec.peek(&p.id) })))
}

async fn term_shells(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    Ok(Json(json!({ "shells": crate::terminal::shells() })))
}

async fn term_list(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    Ok(Json(json!({ "terminals": s.terminals.list() })))
}

/// Starts a shell in a folder: `{ shell, cwd, cols, rows }`.
async fn term_open(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    #[derive(Deserialize)]
    struct O {
        #[serde(flatten)]
        req: crate::terminal::OpenRequest,
        #[serde(default)]
        cwd: String,
    }
    let o: O = parse(&body)?;
    let cwd = self_access().resolve(&o.cwd)?;
    if !cwd.is_dir() {
        return Err(ApiError::not_found(format!("No such folder: {}", cwd.display())));
    }
    let shared = s.clone();
    let term = tokio::task::spawn_blocking(move || shared.terminals.open(&o.req, &cwd))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))??;
    Ok(Json(json!({ "id": term.id, "shell": term.shell, "cwd": crate::paths::display(&term.folder()) })))
}

/// A view of a terminal: its output so far, then live, with keystrokes and sizes back (see
/// `terminal::serve`).
async fn term_socket(State(s): State<AppState>, UrlPath(id): UrlPath<String>, headers: HeaderMap, uri: Uri, ws: WebSocketUpgrade) -> ApiResult<Response> {
    check(&s, &headers, &uri)?;
    let term = s.terminals.get(&id).ok();
    Ok(ws.on_upgrade(move |mut socket| async move {
        match term {
            Some(term) => crate::terminal::serve(term, socket).await,
            // Said over the socket, since a page can't see why one was refused.
            None => {
                let _ = socket.send(Message::Text(r#"{"gone":true}"#.into())).await;
            }
        }
    }))
}

// ---- On-device dictation ------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpeechModelRequest {
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpeechPollRequest {
    #[serde(default)]
    since: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpeechTranscribeRequest {
    wav: String,
    model: String,
    #[serde(default)]
    language: Option<String>,
    #[serde(default)]
    prompt: Option<String>,
}

async fn whatsapp_status(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    Ok(Json(s.whatsapp.status()))
}

async fn whatsapp_link(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    s.whatsapp.link().await?;
    Ok(Json(json!({ "ok": true })))
}

async fn whatsapp_cancel(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    s.whatsapp.cancel().await?;
    Ok(Json(json!({ "ok": true })))
}

async fn whatsapp_unlink(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    s.whatsapp.unlink().await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct WhatsAppChats {
    #[serde(default)]
    query: String,
    limit: i64,
}

async fn whatsapp_chats(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let req: WhatsAppChats = parse(&body)?;
    Ok(Json(json!(s.whatsapp.read(move |db| db.chats(&req.query, req.limit.clamp(1, 200))).await?)))
}

#[derive(Deserialize)]
struct WhatsAppMessages {
    chat: String,
    before: Option<i64>,
    limit: i64,
}

async fn whatsapp_messages(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let req: WhatsAppMessages = parse(&body)?;
    let rows = s.whatsapp.read(move |db| db.messages(&req.chat, req.before, req.limit.clamp(1, 500))).await?;
    let mut result = json!(rows);
    if let (Some(first), Some(name)) = (result.get_mut(0), s.whatsapp.profile_name().await) {
        first["ownerName"] = json!(name);
    }
    Ok(Json(result))
}

#[derive(Deserialize)]
struct WhatsAppSearch {
    query: String,
    chat: Option<String>,
    limit: i64,
}

async fn whatsapp_search(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let req: WhatsAppSearch = parse(&body)?;
    Ok(Json(json!(s.whatsapp.read(move |db| db.search(&req.query, req.chat.as_deref(), req.limit.clamp(1, 200))).await?)))
}

#[derive(Deserialize)]
struct WhatsAppUnanswered {
    after: Option<i64>,
    /// What was said to Clanker itself is asked for apart, so it's left out.
    #[serde(default)]
    talks: bool,
}

/// Without `after`, only how far things are, to listen from there on.
async fn whatsapp_unanswered(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let req: WhatsAppUnanswered = parse(&body)?;
    let (seq, messages, user_at) = s
        .whatsapp
        .read(move |db| {
            let messages = req.after.map(|after| db.unanswered(after, 200, req.talks)).transpose()?.unwrap_or_default();
            // A full page has more behind it.
            let seq = if messages.len() == 200 { messages[199].seq } else { db.last_seq()? };
            let user_at = db.user_wrote(messages.iter().map(|m| m.chat.clone()).collect::<std::collections::HashSet<_>>().into_iter())?;
            Ok((seq, messages, user_at))
        })
        .await?;
    Ok(Json(json!({ "seq": seq, "messages": messages, "userAt": user_at })))
}

#[derive(Deserialize)]
struct WhatsAppSpoken {
    after: Option<i64>,
}

/// What was said to Clanker itself, in the same way.
async fn whatsapp_spoken(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let req: WhatsAppSpoken = parse(&body)?;
    let (seq, messages) = s
        .whatsapp
        .read(move |db| {
            let messages = req.after.map(|after| db.spoken(after, 200)).transpose()?.unwrap_or_default();
            let seq = if messages.len() == 200 { messages[199].seq } else { db.last_seq()? };
            Ok((seq, messages))
        })
        .await?;
    Ok(Json(json!({ "seq": seq, "messages": messages })))
}

#[derive(Deserialize)]
struct WhatsAppPicture {
    chat: String,
    id: String,
}

/// The picture in a message, as a JPEG.
async fn whatsapp_picture(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let req: WhatsAppPicture = parse(&body)?;
    Ok(Json(s.whatsapp.picture(req.chat, req.id).await?))
}

#[derive(Deserialize)]
struct WhatsAppLink {
    url: String,
}

/// Opens a link someone sent, which may only lead out to the internet (see `public_web`).
async fn whatsapp_open(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let req: WhatsAppLink = parse(&body)?;
    let page = crate::public_web::open(&req.url).await.map_err(|e| ApiError::bad(format!("The link couldn’t be opened: {e}.")))?;
    Ok(Json(json!(page)))
}

async fn whatsapp_send(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let req: whatsapp::Send = parse(&body)?;
    Ok(Json(s.whatsapp.send(req).await?))
}

async fn speech_status(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    Ok(Json(serde_json::to_value(s.speech.status()).map_err(|e| ApiError::internal(e.to_string()))?))
}

async fn speech_install(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let req: SpeechModelRequest = parse(&body)?;
    s.speech.install(&req.id).map_err(ApiError::bad)?;
    Ok(Json(json!({ "ok": true })))
}

async fn speech_delete(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let req: SpeechModelRequest = parse(&body)?;
    s.speech.remove(&req.id).map_err(ApiError::bad)?;
    Ok(Json(json!({ "ok": true })))
}

async fn speech_record_start(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    s.speech.record_start().map_err(ApiError::bad)?;
    Ok(Json(json!({ "ok": true })))
}

async fn speech_record_poll(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let req: SpeechPollRequest = parse(&body)?;
    Ok(Json(serde_json::to_value(s.speech.poll(req.since)).map_err(|e| ApiError::internal(e.to_string()))?))
}

async fn speech_record_stop(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    s.speech.record_stop();
    Ok(Json(json!({ "ok": true })))
}

async fn speech_record_cancel(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    s.speech.record_cancel();
    Ok(Json(json!({ "ok": true })))
}

async fn speech_transcribe(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let req: SpeechTranscribeRequest = parse(&body)?;
    let speech = s.speech.clone();
    let result = tokio::task::spawn_blocking(move || speech.transcribe(&req.wav, &req.model, req.language.as_deref(), req.prompt.as_deref()))
        .await
        .map_err(|e| ApiError::internal(format!("Transcription task failed: {e}")))?
        .map_err(ApiError::bad)?;
    Ok(Json(serde_json::to_value(result).map_err(|e| ApiError::internal(e.to_string()))?))
}

// ---- Computer use -------------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ComputerSessionRequest {
    armed: bool,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ComputerObserveRequest {
    #[serde(default)]
    screenshot: bool,
    max_edge: Option<u32>,
    quality: Option<u8>,
}

#[derive(Deserialize)]
struct ComputerCaptionRequest {
    text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ComputerSinceQuery {
    #[serde(default)]
    frame_since: u64,
    #[serde(default)]
    since: u64,
    #[serde(default)]
    wait: u64,
    /// Leave the last screenshot out of the state (the overlay doesn't draw it).
    #[serde(default)]
    no_frame: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ComputerPermissionRequest {
    kind: String,
}

async fn computer_status(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    Ok(Json(s.computer.status()))
}

async fn computer_windows(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let computer = s.computer.clone();
    let result = tokio::task::spawn_blocking(move || computer.windows())
        .await
        .map_err(|e| ApiError::internal(format!("Window list failed: {e}")))?
        .map_err(ApiError::bad)?;
    Ok(Json(result))
}

async fn computer_session(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let req: ComputerSessionRequest = parse(&body)?;
    let since = s.computer.arm(req.armed);
    Ok(Json(json!({ "ok": true, "since": since })))
}

async fn computer_observe(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let req: ComputerObserveRequest = parse(&body)?;
    let computer = s.computer.clone();
    let result = tokio::task::spawn_blocking(move || computer.observe(req.screenshot, req.max_edge.unwrap_or(1280), req.quality.unwrap_or(70)))
        .await
        .map_err(|e| ApiError::internal(format!("Observe failed: {e}")))?
        .map_err(ApiError::bad)?;
    Ok(Json(result))
}

async fn computer_frame(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let req: ComputerObserveRequest = parse(&body)?;
    let computer = s.computer.clone();
    let result = tokio::task::spawn_blocking(move || computer.frame(req.max_edge.unwrap_or(1024), req.quality.unwrap_or(60)))
        .await
        .map_err(|e| ApiError::internal(format!("Frame capture failed: {e}")))?
        .map_err(ApiError::bad)?;
    Ok(Json(result))
}

async fn computer_act(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let value: Value = parse(&body)?;
    let computer = s.computer.clone();
    let result = tokio::task::spawn_blocking(move || computer.act(value))
        .await
        .map_err(|e| ApiError::internal(format!("Action failed: {e}")))?
        .map_err(ApiError::bad)?;
    Ok(Json(result))
}

async fn computer_caption(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let req: ComputerCaptionRequest = parse(&body)?;
    s.computer.caption(&req.text);
    Ok(Json(json!({ "ok": true })))
}

async fn computer_stop(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    s.computer.stop();
    Ok(Json(json!({ "ok": true })))
}

async fn computer_resume(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    s.computer.resume();
    Ok(Json(json!({ "ok": true })))
}

async fn computer_state(State(s): State<AppState>, Query(q): Query<ComputerSinceQuery>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    Ok(Json(s.computer.state(q.frame_since, !q.no_frame)))
}

async fn computer_events(State(s): State<AppState>, Query(q): Query<ComputerSinceQuery>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    Ok(Json(s.computer.wait_events(q.since, q.wait).await))
}

/// Opens the macOS System Settings pane for a permission computer use needs:
/// `{ "kind": "accessibility" | "screen_recording" }`. The page calls it from the permission rows
/// in Settings → Computer, then refreshes the status when the window comes back into focus.
async fn computer_permission_open(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let req: ComputerPermissionRequest = parse(&body)?;
    if !cfg!(target_os = "macos") {
        return Err(ApiError::bad("Opening permission settings is only available on macOS."));
    }
    let url = match req.kind.as_str() {
        "accessibility" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
        "screen_recording" => "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
        _ => return Err(ApiError::bad("Unknown permission kind.")),
    };
    let url = url.to_string();
    tokio::task::spawn_blocking(move || -> ApiResult<()> {
        let status = std::process::Command::new("/usr/bin/open")
            .arg(&url)
            .status()
            .map_err(|e| ApiError::bad(format!("Couldn't open System Settings: {e}")))?;
        if !status.success() {
            return Err(ApiError::bad(format!(
                "Couldn't open System Settings ({status}). Open System Settings → Privacy & Security yourself."
            )));
        }
        Ok(())
    })
    .await
    .map_err(|e| ApiError::internal(format!("Opening System Settings failed: {e}")))??;
    Ok(Json(json!({ "ok": true })))
}

async fn computer_orb(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    Ok(Json(s.computer.orb_state()))
}

async fn computer_ui(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let ui: Value = parse(&body)?;
    s.computer.set_ui(ui);
    Ok(Json(json!({ "ok": true })))
}

async fn computer_command(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let data: Value = parse(&body)?;
    if !data.get("cmd").is_some_and(Value::is_string) {
        return Err(ApiError::bad("Pass a cmd.".to_string()));
    }
    s.computer.command(data);
    Ok(Json(json!({ "ok": true })))
}

async fn term_close(State(s): State<AppState>, UrlPath(id): UrlPath<String>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    Ok(Json(json!({ "closed": s.terminals.close(&id) })))
}

async fn host_view(s: &Shared) -> Value {
    let st = s.state.read().await;
    let lan = s.lan_status.read().await.clone();
    json!({
        "deviceId": st.device_id,
        "name": st.name,
        "os": std::env::consts::OS,
        "shell": exec::shell_name(),
        "lanEnabled": st.lan_enabled,
        "lanPort": st.lan_port,
        "lan": lan,
        "addresses": pairing::urls(st.lan_port),
        "folders": st.folders,
        "onClose": st.on_close(),
        "startIn": st.start_in,
        "web": s.web.status.lock().unwrap().clone(),
    })
}

async fn host(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    Ok(Json(host_view(&s).await))
}

async fn settings(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Patch {
        name: Option<String>,
        lan_enabled: Option<bool>,
        lan_port: Option<u16>,
        folders: Option<Vec<Folder>>,
        on_close: Option<OnClose>,
        start_in: Option<StartIn>,
    }
    let p: Patch = parse(&body)?;
    let restart = {
        let mut st = s.state.write().await;
        let before = (st.lan_enabled, st.lan_port);
        if let Some(name) = p.name {
            let name: String = name.trim().chars().take(60).collect();
            if !name.is_empty() {
                st.name = name;
            }
        }
        if let Some(v) = p.lan_enabled {
            st.lan_enabled = v;
        }
        if let Some(v) = p.lan_port {
            if v < 1024 {
                return Err(ApiError::bad("Pick a port from 1024 up."));
            }
            st.lan_port = v;
        }
        if let Some(folders) = p.folders {
            let mut clean = Vec::new();
            for f in folders {
                let path = crate::paths::normalize(&crate::paths::from_input(&f.path))?;
                if !path.is_absolute() {
                    return Err(ApiError::bad(format!("{} isn't a full path.", f.path)));
                }
                if !path.is_dir() {
                    return Err(ApiError::not_found(format!("No such folder: {}", path.display())));
                }
                let label = if f.label.trim().is_empty() {
                    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.to_string_lossy().into_owned())
                } else {
                    f.label.trim().to_string()
                };
                clean.push(Folder { path: path.to_string_lossy().replace('\\', "/"), label });
            }
            st.folders = clean;
        }
        if p.on_close.is_some() {
            st.on_close = p.on_close;
        }
        if let Some(v) = p.start_in {
            st.start_in = v;
        }
        st.save()?;
        before != (st.lan_enabled, st.lan_port)
    };
    if restart {
        restart_lan(&s).await;
    }
    Ok(Json(host_view(&s).await))
}

/// A paired device as the app keeps it. The app's list is the one that counts; the host has a copy
/// to check requests by.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct PeerRecord {
    id: String,
    token: String,
    name: String,
    permission: Permission,
    #[serde(default)]
    device_id: Option<String>,
    #[serde(default)]
    platform: Option<String>,
    #[serde(default)]
    node: Option<String>,
}

/// The devices let in so far, for the app to take over the ones paired before it kept them itself.
async fn peers(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let st = s.state.read().await;
    let list: Vec<PeerRecord> = st
        .peers
        .iter()
        .filter(|p| p.joined)
        .map(|p| PeerRecord {
            id: p.id.clone(),
            token: p.token.clone(),
            name: p.name.clone(),
            permission: p.permission,
            device_id: p.device_id.clone(),
            platform: p.platform.clone(),
            node: p.node.clone(),
        })
        .collect();
    Ok(Json(json!({ "peers": list })))
}

/// Replaces who is let in.
async fn set_peers(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    #[derive(Deserialize)]
    struct P {
        peers: Vec<PeerRecord>,
    }
    let p: P = parse(&body)?;
    if p.peers.iter().any(|x| x.id.is_empty() || x.token.len() < 32) {
        return Err(ApiError::bad("A paired device needs an id and a token."));
    }
    let mut st = s.state.write().await;
    let before = std::mem::take(&mut st.peers);
    st.peers = p
        .peers
        .into_iter()
        .map(|x| {
            let known = before.iter().find(|b| b.id == x.id);
            Peer {
                created_at: known.map_or_else(now_ms, |b| b.created_at),
                last_seen: known.map_or(0, |b| b.last_seen),
                id: x.id,
                name: x.name,
                token: x.token,
                permission: x.permission,
                device_id: x.device_id,
                platform: x.platform,
                node: x.node,
                joined: true,
            }
        })
        .collect();
    st.save()?;
    drop(st);
    crate::anywhere::set_peers(&s).await;
    Ok(Json(json!({ "ok": true })))
}

/// Where else devices may be, by device id: seen on the network (see `mdns`), or reachable from any
/// (see `anywhere`).
async fn found(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let mut all = s.discovery.found();
    for (id, url) in crate::anywhere::urls(&s).await {
        all.entry(id).or_default().push(url);
    }
    Ok(Json(json!(all)))
}

/// Whether this computer can be reached from any network, what by, and how devices are connected there.
async fn anywhere_view(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    Ok(Json(crate::anywhere::view(&s).await))
}

async fn set_anywhere(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    #[derive(Deserialize)]
    struct A {
        on: bool,
    }
    let a: A = parse(&body)?;
    let changed = {
        let mut st = s.state.write().await;
        let changed = st.anywhere != a.on;
        st.anywhere = a.on;
        if changed {
            st.save()?;
        }
        changed
    };
    if changed {
        crate::anywhere::restart(&s).await;
    }
    Ok(Json(crate::anywhere::view(&s).await))
}

/// Native open/save dialogs, for attaching files and choosing folders to share.
/// Files copied in the file manager, which a webview's paste event doesn't reliably carry.
async fn clipboard_files(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let paths = tokio::task::spawn_blocking(copied_files).await.map_err(|e| ApiError::internal(e.to_string()))?;
    let out: Vec<Value> = paths
        .iter()
        .filter_map(|p| {
            let st = fsops::stat(p);
            (st.exists && !st.dir).then(|| {
                json!({ "path": p.to_string_lossy(), "uri": crate::paths::to_uri(p, false), "name": p.file_name().map(|n| n.to_string_lossy().into_owned()), "size": st.size })
            })
        })
        .collect();
    Ok(Json(json!({ "paths": out })))
}

#[cfg(windows)]
fn copied_files() -> Vec<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard};
    use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};
    const CF_HDROP: u32 = 15;
    unsafe {
        if IsClipboardFormatAvailable(CF_HDROP).is_err() {
            return Vec::new();
        }
        // Another app can hold the clipboard for a moment (a clipboard manager reading the copy).
        let mut opened = false;
        for _ in 0..10 {
            if OpenClipboard(None).is_ok() {
                opened = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        if !opened {
            return Vec::new();
        }
        let mut out = Vec::new();
        if let Ok(handle) = GetClipboardData(CF_HDROP) {
            let drop = HDROP(handle.0);
            for i in 0..DragQueryFileW(drop, u32::MAX, None) {
                let len = DragQueryFileW(drop, i, None) as usize;
                let mut buf = vec![0u16; len + 1];
                DragQueryFileW(drop, i, Some(&mut buf));
                out.push(PathBuf::from(std::ffi::OsString::from_wide(&buf[..len])));
            }
        }
        let _ = CloseClipboard();
        out
    }
}

#[cfg(not(windows))]
fn copied_files() -> Vec<PathBuf> {
    Vec::new()
}

async fn dialog(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    #[derive(Deserialize, Default)]
    #[serde(default, rename_all = "camelCase")]
    struct D {
        kind: String,
        multiple: bool,
        title: Option<String>,
        extensions: Vec<String>,
        default_name: Option<String>,
    }
    let d: D = parse(&body)?;
    let paths = tokio::task::spawn_blocking(move || {
        let mut dlg = rfd::FileDialog::new();
        if let Some(t) = &d.title {
            dlg = dlg.set_title(t);
        }
        if !d.extensions.is_empty() {
            let exts: Vec<&str> = d.extensions.iter().map(|e| e.trim_start_matches('.')).collect();
            dlg = dlg.add_filter("Files", &exts);
        }
        let picked: Vec<PathBuf> = match d.kind.as_str() {
            "folder" => dlg.pick_folder().into_iter().collect(),
            "save" => {
                if let Some(n) = &d.default_name {
                    dlg = dlg.set_file_name(n);
                }
                dlg.save_file().into_iter().collect()
            }
            _ if d.multiple => dlg.pick_files().unwrap_or_default(),
            _ => dlg.pick_file().into_iter().collect(),
        };
        picked
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?;
    let out: Vec<Value> = paths
        .iter()
        .map(|p| {
            let st = fsops::stat(p);
            json!({ "path": p.to_string_lossy(), "uri": crate::paths::to_uri(p, st.dir), "name": p.file_name().map(|n| n.to_string_lossy().into_owned()), "size": st.size })
        })
        .collect();
    Ok(Json(json!({ "paths": out })))
}

/// Opens a link in the browser, or a file or folder in its default app.
async fn open_target(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    #[derive(Deserialize)]
    struct O {
        target: String,
        #[serde(default)]
        reveal: bool,
    }
    let o: O = parse(&body)?;
    let target = if o.target.starts_with("file://") || !o.target.contains("://") {
        crate::paths::from_input(&o.target).to_string_lossy().into_owned()
    } else {
        o.target.clone()
    };
    if !(target.starts_with("http://") || target.starts_with("https://") || target.starts_with("mailto:") || std::path::Path::new(&target).exists()) {
        return Err(ApiError::bad("Only web links and existing files can be opened."));
    }
    if o.reveal {
        // A folder's own window, or the folder a file is in with the file selected.
        let path = std::path::Path::new(&target);
        if path.is_file() {
            crate::openwith::reveal(path).map_err(ApiError::internal)?;
            return Ok(Json(json!({ "ok": true })));
        }
    }
    open::that_detached(&target).map_err(|e| ApiError::internal(e.to_string()))?;
    Ok(Json(json!({ "ok": true })))
}

/// "Open with": `list` the apps that can open a file, `open` it in one (by its id from the list),
/// or `choose` one in the system's own dialog.
async fn open_with(State(s): State<AppState>, headers: HeaderMap, uri: Uri, UrlPath(op): UrlPath<String>, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    #[derive(Deserialize)]
    struct O {
        target: String,
        #[serde(default)]
        app: String,
    }
    let o: O = parse(&body)?;
    let path = crate::paths::from_input(&o.target);
    if !path.is_file() {
        return Err(ApiError::bad("Only existing files can be opened."));
    }
    // Shell calls that load other apps' code: off the async workers.
    let done = tokio::task::spawn_blocking(move || match op.as_str() {
        "list" => Ok(json!({ "apps": crate::openwith::handlers(&path) })),
        "open" => crate::openwith::open_in(&path, &o.app).map(|_| json!({ "ok": true })),
        "choose" => crate::openwith::choose(&path).map(|_| json!({ "ok": true })),
        _ => Err(format!("Unknown operation {op}.")),
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?;
    done.map(Json).map_err(ApiError::internal)
}

async fn rpc_next(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Response> {
    check(&s, &headers, &uri)?;
    match s.rpc.next(Duration::from_secs(25)).await {
        Some(req) => Ok(Json(req).into_response()),
        None => Ok(StatusCode::NO_CONTENT.into_response()),
    }
}

async fn rpc_reply(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let reply: rpc::RpcReply = parse(&body)?;
    Ok(Json(json!({ "delivered": s.rpc.reply(reply).await })))
}

fn link_error(e: LinkError) -> ApiError {
    match e {
        LinkError::NoEngine => ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "Clanker isn't running on this computer, or is still starting."),
        LinkError::Gone => ApiError::new(StatusCode::GONE, "This page lost its connection to Clanker."),
        LinkError::Timeout => ApiError::new(StatusCode::GATEWAY_TIMEOUT, "Clanker didn't answer in time."),
    }
}

/// The whole state goes to a new page as one message, so messages may be large.
fn large(ws: WebSocketUpgrade) -> WebSocketUpgrade {
    ws.max_message_size(512 * 1024 * 1024).max_frame_size(512 * 1024 * 1024)
}

/// The desktop app's page, which does the work for the web version's (see `link`).
async fn link_engine(State(s): State<AppState>, headers: HeaderMap, uri: Uri, ws: WebSocketUpgrade) -> ApiResult<Response> {
    check(&s, &headers, &uri)?;
    Ok(large(ws).on_upgrade(move |socket| async move { s.link.engine(socket).await }))
}

/// Adds a page of the web version, waiting for the desktop app's when that is still starting.
async fn link_join(State(s): State<AppState>, headers: HeaderMap, uri: Uri) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    s.link.wait_engine(Duration::from_secs(5)).await;
    Ok(Json(json!({ "id": s.link.join().map_err(link_error)? })))
}

#[derive(Deserialize)]
struct After {
    #[serde(default)]
    after: u64,
}

async fn link_socket(
    State(s): State<AppState>,
    UrlPath(id): UrlPath<String>,
    Query(q): Query<After>,
    headers: HeaderMap,
    uri: Uri,
    ws: WebSocketUpgrade,
) -> ApiResult<Response> {
    check(&s, &headers, &uri)?;
    Ok(large(ws).on_upgrade(move |socket| async move { s.link.client(id, q.after, socket).await }))
}

async fn link_drain(
    State(s): State<AppState>,
    UrlPath(id): UrlPath<String>,
    Query(q): Query<After>,
    headers: HeaderMap,
    uri: Uri,
) -> ApiResult<Response> {
    check(&s, &headers, &uri)?;
    let text = s.link.drain(&id, q.after).map_err(link_error)?;
    Ok(([("content-type", "application/json"), ("cache-control", "no-store")], text).into_response())
}

async fn link_send(State(s): State<AppState>, UrlPath(id): UrlPath<String>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    s.link.send(&id, object(&body)?).map_err(link_error)?;
    Ok(Json(json!({ "ok": true })))
}

/// Has the desktop app's page run something: `{ name, args }`, with `waitMs` unless it may take as
/// long as it likes.
async fn link_call(State(s): State<AppState>, UrlPath(id): UrlPath<String>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let message = object(&body)?;
    let wait = message["waitMs"].as_u64().map(Duration::from_millis);
    Ok(Json(s.link.call(&id, message, wait).await.map_err(link_error)?))
}

/// A body that has to be a JSON object, as the link adds fields to it.
fn object(body: &[u8]) -> ApiResult<Value> {
    Ok(Value::Object(parse(body)?))
}

/// Lets a browser in to the web version (see `web`): what the desktop app's window is told at
/// launch, and the key to come back with.
async fn web_session(State(s): State<AppState>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    if !web::admits(&s, &headers).await {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "This browser hasn't been let in to Clanker, or its link was used already or ran out.",
        ));
    }
    let mut out = about(&s).await;
    out["token"] = json!(s.local_token);
    out["webKey"] = json!(s.state.read().await.web_key);
    Ok(Json(out))
}

/// A link that opens the web version, opened here in the default browser with `open`.
async fn web_link(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    #[derive(Deserialize)]
    struct L {
        #[serde(default)]
        open: bool,
    }
    let l: L = parse(&body)?;
    let url = if l.open { web::open(&s)? } else { web::link(&s)? };
    Ok(Json(json!({ "url": url })))
}

#[derive(Deserialize)]
struct ImagePath {
    path: String,
}

/// An image's pixel size, for the web build's expo-image-manipulator.
async fn image_info(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let p: ImagePath = parse(&body)?;
    let path = self_access().resolve(&p.path)?;
    let (w, h) = tokio::task::spawn_blocking(move || image::image_dimensions(&path))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?
        .map_err(|e| ApiError::bad(format!("Not an image this app can read: {e}")))?;
    Ok(Json(json!({ "width": w, "height": h })))
}

/// Scales an image and saves it as JPEG, PNG or WebP in the cache folder.
async fn image_convert(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    #[derive(Deserialize)]
    struct C {
        path: String,
        width: u32,
        height: u32,
        #[serde(default)]
        format: String,
        #[serde(default = "q")]
        quality: u8,
        #[serde(default)]
        base64: bool,
    }
    fn q() -> u8 {
        90
    }
    let c: C = parse(&body)?;
    let src = self_access().resolve(&c.path)?;
    let dir = s.opts.cache_dir.join("ImageManipulator");
    let result = tokio::task::spawn_blocking(move || -> anyhow::Result<(PathBuf, u32, u32, Option<String>)> {
        std::fs::create_dir_all(&dir)?;
        let img = image::ImageReader::open(&src)?.with_guessed_format()?.decode()?;
        let img = if img.width() != c.width || img.height() != c.height {
            img.resize_exact(c.width.max(1), c.height.max(1), image::imageops::FilterType::Lanczos3)
        } else {
            img
        };
        let (ext, fmt) = match c.format.as_str() {
            "png" => ("png", image::ImageFormat::Png),
            "webp" => ("webp", image::ImageFormat::WebP),
            _ => ("jpg", image::ImageFormat::Jpeg),
        };
        let out = dir.join(format!("{}.{ext}", crate::auth::random_hex(8)));
        let mut buf = std::io::Cursor::new(Vec::new());
        if fmt == image::ImageFormat::Jpeg {
            let rgb = img.to_rgb8();
            let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, c.quality.clamp(1, 100));
            enc.encode_image(&rgb)?;
        } else {
            img.write_to(&mut buf, fmt)?;
        }
        let bytes = buf.into_inner();
        std::fs::write(&out, &bytes)?;
        let b64 = c.base64.then(|| {
            use base64::Engine;
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        });
        Ok((out, img.width(), img.height(), b64))
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(|e| ApiError::bad(format!("Couldn't convert the image: {e}")))?;
    let (out, w, h, b64) = result;
    Ok(Json(json!({ "uri": crate::paths::to_uri(&out, false), "width": w, "height": h, "base64": b64 })))
}

/// Registers a folder a page may load from, and returns its id for `/local/files/<id>/...` URLs.
async fn scope(State(s): State<AppState>, headers: HeaderMap, uri: Uri, body: Bytes) -> ApiResult<Json<Value>> {
    check(&s, &headers, &uri)?;
    let p: ImagePath = parse(&body)?;
    let dir = self_access().resolve(&p.path)?;
    if !dir.is_dir() {
        return Err(ApiError::not_found(format!("No such folder: {}", dir.display())));
    }
    let mut scopes = s.scopes.lock().unwrap();
    if let Some((id, _)) = scopes.iter().find(|(_, d)| **d == dir) {
        return Ok(Json(json!({ "scope": id })));
    }
    let id = auth::random_hex(16);
    scopes.insert(id.clone(), dir);
    Ok(Json(json!({ "scope": id })))
}

/// A file inside a registered folder. No token: the folder id is the capability, and nothing
/// outside that folder can be reached through it.
async fn scoped_file(State(s): State<AppState>, UrlPath((scope, rest)): UrlPath<(String, String)>, headers: HeaderMap) -> ApiResult<Response> {
    let root = s.scopes.lock().unwrap().get(&scope).cloned().ok_or_else(|| ApiError::not_found("Unknown folder."))?;
    let access = Access { roots: Some(vec![root.clone()]), write: false, base: root };
    let rel = percent_encoding::percent_decode_str(&rest).decode_utf8_lossy().into_owned();
    if rel.contains(':') || rel.starts_with('/') || rel.starts_with('\\') {
        return Err(ApiError::forbidden("Only paths inside the folder."));
    }
    send_file_ranged(access.resolve(&rel)?, &headers).await
}
