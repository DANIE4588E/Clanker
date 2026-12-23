//! The device API (`/v1/*`): what paired devices may do here. Every request is signed with the
//! peer's token (see `auth`), and reaches only the shared folders, for a peer with access to them.
//! `/v1/pair` is how a device becomes one: it proves that it has the code shown here.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::extract::{ConnectInfo, DefaultBodyLimit, Path as UrlPath, Query, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::{self, Verified};
use crate::paths::Access;
use crate::state::Peer;
use crate::{exec, fsops, now_ms, search, transfer, ApiError, ApiResult, AppState, Shared};

pub const PROTOCOL: u32 = 2;

pub fn router(shared: AppState) -> Router {
    Router::new()
        .route("/v1/info", get(info))
        .route("/v1/pair", post(pair).layer(DefaultBodyLimit::max(16 * 1024)))
        .route("/v1/fs/read", get(read))
        .route("/v1/fs/write", put(write))
        .route("/v1/fs/{op}", post(fs_json))
        .route("/v1/exec", post(run))
        .route("/v1/exec/kill", post(kill))
        .route("/v1/transfer/ticket", post(ticket))
        .route("/v1/transfer/upload", put(upload))
        .route("/v1/transfer/push", post(push))
        .route("/v1/app/{method}", post(app).layer(DefaultBodyLimit::max(256 * 1024 * 1024)))
        .with_state(shared)
}

/// Verifies a request and returns the peer it came from, with what that peer may reach.
async fn authed(s: &Shared, method: &Method, uri: &Uri, headers: &HeaderMap, body: Option<&[u8]>) -> ApiResult<(Verified, Peer, Access)> {
    let path = uri.path_and_query().map(|p| p.as_str()).unwrap_or("/");
    let (host_id, peers) = {
        let st = s.state.read().await;
        (st.device_id.clone(), st.peers.clone())
    };
    let verified = {
        let mut replay = s.replay.lock().await;
        auth::verify(
            headers,
            method.as_str(),
            path,
            &host_id,
            |id| peers.iter().find(|p| p.id == id).map(|p| p.token.clone()),
            body,
            &mut replay,
        )?
    };
    let peer = {
        let mut st = s.state.write().await;
        let peer = st.peer_mut(&verified.peer_id).ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "Unknown device."))?;
        peer.last_seen = now_ms();
        let first = !peer.joined;
        peer.joined = true;
        let peer = peer.clone();
        if first {
            let _ = st.save();
        }
        peer
    };
    let access = peer_access(s, &peer).await;
    Ok((verified, peer, access))
}

async fn peer_access(s: &Shared, peer: &Peer) -> Access {
    let st = s.state.read().await;
    let roots: Vec<PathBuf> = st.folders.iter().map(|f| crate::paths::from_input(&f.path)).collect();
    Access {
        base: roots.first().cloned().unwrap_or_else(|| PathBuf::from("/nonexistent-no-shared-folders")),
        roots: Some(roots),
        write: peer.permission.uses_files(),
    }
}

/// Whether a peer gets at files and the shell at all.
fn no_folders(peer: &Peer, access: &Access) -> ApiResult<()> {
    if !peer.permission.uses_files() {
        return Err(ApiError::forbidden("This device is paired for syncing only. To use its files, give this one full access in Clanker on that device: Settings → Devices."));
    }
    match &access.roots {
        Some(r) if r.is_empty() => Err(ApiError::forbidden("This device hasn't shared any folders. Add one in Clanker on that device: Settings → Devices.")),
        _ => Ok(()),
    }
}

fn parse<T: for<'de> Deserialize<'de>>(body: &[u8]) -> ApiResult<T> {
    serde_json::from_slice(if body.is_empty() { b"{}" } else { body }).map_err(|e| ApiError::bad(format!("Bad request body: {e}")))
}

async fn info(State(s): State<AppState>, method: Method, uri: Uri, headers: HeaderMap) -> ApiResult<Response> {
    let (v, peer, _) = authed(&s, &method, &uri, &headers, Some(b"")).await?;
    let (body, host_id, token) = {
        let st = s.state.read().await;
        let body = json!({
            "protocol": PROTOCOL,
            "deviceId": st.device_id,
            "name": st.name,
            "os": std::env::consts::OS,
            "shell": exec::shell_name(),
            "folders": if peer.permission.uses_files() { st.folders.clone() } else { vec![] },
            "permission": peer.permission,
            "peerName": peer.name,
            "appOpen": s.rpc.app_open(),
            "time": now_ms(),
        });
        (serde_json::to_vec(&body).unwrap(), st.device_id.clone(), peer.token.clone())
    };
    let sig = auth::response_signature(&token, &v.nonce, &host_id, &body);
    let mut res = (StatusCode::OK, [("content-type", "application/json")], body).into_response();
    res.headers_mut()
        .insert(HeaderName::from_static("x-clanker-response-signature"), HeaderValue::from_str(&sig).unwrap());
    Ok(res)
}

/// A device asking to pair: for this host's own code when it made one, else for the app.
async fn pair(State(s): State<AppState>, ConnectInfo(from): ConnectInfo<SocketAddr>, body: Bytes) -> ApiResult<Response> {
    if let Some(answer) = crate::pairing::answer(&s, &body).await? {
        return Ok(Json(answer).into_response());
    }
    // Anyone on the network can ask, so only a few are passed on at a time.
    let _turn = s.pairing.try_acquire().map_err(|_| ApiError::new(StatusCode::TOO_MANY_REQUESTS, "Too many devices are asking to pair. Try again in a moment."))?;
    let request = crate::rpc::RpcRequest { id: String::new(), method: "pair".into(), peer_id: None, address: Some(from.ip().to_string()), body: parse(&body)? };
    answered(s.rpc.call(request, Duration::from_secs(20)).await?)
}

fn answered(reply: crate::rpc::RpcReply) -> ApiResult<Response> {
    let status = StatusCode::from_u16(reply.status).unwrap_or(StatusCode::OK);
    Ok((status, Json(reply.body)).into_response())
}

/// The JSON file operations, shared with the local API.
pub async fn fs_dispatch(access: &Access, op: &str, body: &[u8]) -> ApiResult<Value> {
    #[derive(Deserialize)]
    struct P {
        path: String,
    }
    match op {
        "stat" => {
            let p: P = parse(body)?;
            let path = access.resolve(&p.path)?;
            Ok(json!(tokio::task::spawn_blocking(move || fsops::stat(&path)).await.map_err(|e| ApiError::internal(e.to_string()))?))
        }
        "list" => {
            let p: P = parse(body)?;
            let path = access.resolve(&p.path)?;
            Ok(json!({ "entries": tokio::task::spawn_blocking(move || fsops::list(&path)).await.map_err(|e| ApiError::internal(e.to_string()))?? }))
        }
        "walk" => {
            let r: search::GlobRequest = parse(body)?;
            let path = access.resolve(&r.path)?;
            let limit = r.limit.clamp(1, 20_000);
            Ok(json!({ "entries": tokio::task::spawn_blocking(move || fsops::walk(&path, limit)).await.map_err(|e| ApiError::internal(e.to_string()))?? }))
        }
        "create" => {
            #[derive(Deserialize)]
            struct C {
                path: String,
                #[serde(flatten)]
                options: fsops::CreateOptions,
            }
            let c: C = parse(body)?;
            fsops::create(&access.resolve_for_write(&c.path)?, &c.options)?;
            Ok(json!({ "ok": true }))
        }
        "delete" => {
            let p: P = parse(body)?;
            let path = access.resolve_for_write(&p.path)?;
            tokio::task::spawn_blocking(move || fsops::remove(&path)).await.map_err(|e| ApiError::internal(e.to_string()))??;
            Ok(json!({ "ok": true }))
        }
        "copy" | "move" => {
            let r: fsops::Relocate = parse(body)?;
            let from = if op == "move" { access.resolve_for_write(&r.from)? } else { access.resolve(&r.from)? };
            let to = access.resolve_for_write(&r.to)?;
            let keep = op == "copy";
            let target = tokio::task::spawn_blocking(move || fsops::relocate(&from, &to, r.overwrite, r.into, keep))
                .await
                .map_err(|e| ApiError::internal(e.to_string()))??;
            Ok(json!({ "path": crate::paths::display(&target), "uri": crate::paths::to_uri(&target, target.is_dir()) }))
        }
        "search" => {
            let r: search::SearchRequest = parse(body)?;
            let root = search::root_of(access.resolve(&r.path)?)?;
            let out = tokio::task::spawn_blocking(move || search::search(&root, &r)).await.map_err(|e| ApiError::internal(e.to_string()))??;
            Ok(json!(out))
        }
        "glob" => {
            let r: search::GlobRequest = parse(body)?;
            let root = search::root_of(access.resolve(&r.path)?)?;
            let out = tokio::task::spawn_blocking(move || search::glob(&root, &r)).await.map_err(|e| ApiError::internal(e.to_string()))??;
            Ok(json!(out))
        }
        "tree" => {
            let r: search::GlobRequest = parse(body)?;
            let root = search::root_of(access.resolve(&r.path)?)?;
            let out = tokio::task::spawn_blocking(move || search::tree(&root, &r)).await.map_err(|e| ApiError::internal(e.to_string()))??;
            Ok(json!(out))
        }
        "resolve" => {
            // Where a path lands, for the client to name it in results.
            let p: P = parse(body)?;
            let path = access.resolve(&p.path)?;
            Ok(json!({ "path": crate::paths::display(&path) }))
        }
        _ => Err(ApiError::not_found(format!("Unknown file operation \"{op}\"."))),
    }
}

async fn fs_json(State(s): State<AppState>, UrlPath(op): UrlPath<String>, method: Method, uri: Uri, headers: HeaderMap, body: Bytes) -> ApiResult<Json<Value>> {
    let (_, peer, access) = authed(&s, &method, &uri, &headers, Some(&body)).await?;
    no_folders(&peer, &access)?;
    Ok(Json(fs_dispatch(&access, &op, &body).await?))
}

#[derive(Deserialize)]
pub struct PathQuery {
    pub path: String,
    #[serde(default)]
    pub append: Option<String>,
    #[serde(default)]
    pub t: Option<String>,
}

/// A file's bytes, with its size and modification time in headers.
pub async fn send_file(path: PathBuf) -> ApiResult<Response> {
    let meta = tokio::fs::metadata(&path).await?;
    if meta.is_dir() {
        return Err(ApiError::bad(format!("{} is a folder.", path.display())));
    }
    let file = tokio::fs::File::open(&path).await?;
    let mime = mime_guess::from_path(&path).first_or_octet_stream();
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut res = Body::from_stream(tokio_util::io::ReaderStream::new(file)).into_response();
    let h = res.headers_mut();
    h.insert("content-type", HeaderValue::from_str(mime.as_ref()).unwrap_or(HeaderValue::from_static("application/octet-stream")));
    h.insert("content-length", HeaderValue::from(meta.len()));
    h.insert("x-clanker-size", HeaderValue::from(meta.len()));
    h.insert("x-clanker-mtime", HeaderValue::from_str(&mtime.to_string()).unwrap());
    h.insert("cache-control", HeaderValue::from_static("no-store"));
    h.insert("accept-ranges", HeaderValue::from_static("bytes"));
    Ok(res)
}

/// A file, or with a `Range: bytes=a-b` header, that part of it, so video and audio players can
/// seek. Several ranges in one request aren't supported: the whole file comes back instead.
pub async fn send_file_ranged(path: PathBuf, headers: &HeaderMap) -> ApiResult<Response> {
    let spec = headers
        .get("range")
        .and_then(|v| v.to_str().ok())
        .and_then(|r| r.trim().strip_prefix("bytes="))
        .filter(|r| !r.contains(','))
        .map(str::to_string);
    let Some(spec) = spec else { return send_file(path).await };
    let meta = tokio::fs::metadata(&path).await?;
    if meta.is_dir() {
        return Err(ApiError::bad(format!("{} is a folder.", path.display())));
    }
    let len = meta.len();
    let (a, b) = spec.split_once('-').unwrap_or((spec.as_str(), ""));
    let range = match (a.trim().parse::<u64>().ok(), b.trim().parse::<u64>().ok()) {
        (Some(start), Some(end)) => Some((start, end.min(len.saturating_sub(1)))),
        (Some(start), None) => Some((start, len.saturating_sub(1))),
        // The last n bytes.
        (None, Some(n)) if n > 0 => Some((len.saturating_sub(n), len.saturating_sub(1))),
        _ => None,
    };
    let Some((start, end)) = range.filter(|(s, e)| s <= e && *s < len) else {
        let mut res = StatusCode::RANGE_NOT_SATISFIABLE.into_response();
        res.headers_mut().insert("content-range", HeaderValue::from_str(&format!("bytes */{len}")).unwrap());
        return Ok(res);
    };
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let mut file = tokio::fs::File::open(&path).await?;
    file.seek(std::io::SeekFrom::Start(start)).await?;
    let count = end - start + 1;
    let mut res = Body::from_stream(tokio_util::io::ReaderStream::new(file.take(count))).into_response();
    *res.status_mut() = StatusCode::PARTIAL_CONTENT;
    let mime = mime_guess::from_path(&path).first_or_octet_stream();
    let h = res.headers_mut();
    h.insert("content-type", HeaderValue::from_str(mime.as_ref()).unwrap_or(HeaderValue::from_static("application/octet-stream")));
    h.insert("content-length", HeaderValue::from(count));
    h.insert("content-range", HeaderValue::from_str(&format!("bytes {start}-{end}/{len}")).unwrap());
    h.insert("accept-ranges", HeaderValue::from_static("bytes"));
    h.insert("cache-control", HeaderValue::from_static("no-store"));
    Ok(res)
}

async fn read(State(s): State<AppState>, Query(q): Query<PathQuery>, method: Method, uri: Uri, headers: HeaderMap) -> ApiResult<Response> {
    let (_, peer, access) = authed(&s, &method, &uri, &headers, Some(b"")).await?;
    no_folders(&peer, &access)?;
    send_file(access.resolve(&q.path)?).await
}

async fn write(State(s): State<AppState>, Query(q): Query<PathQuery>, method: Method, uri: Uri, headers: HeaderMap, body: Body) -> ApiResult<Json<Value>> {
    let (_, peer, access) = authed(&s, &method, &uri, &headers, None).await?;
    no_folders(&peer, &access)?;
    let path = access.resolve_for_write(&q.path)?;
    if q.append.as_deref() == Some("1") {
        let bytes = axum::body::to_bytes(body, 512 * 1024 * 1024).await.map_err(|e| ApiError::bad(e.to_string()))?;
        fsops::write(&path, &bytes, true)?;
        return Ok(Json(json!({ "bytes": bytes.len() })));
    }
    let n = transfer::receive(&path, body).await?;
    Ok(Json(json!({ "bytes": n })))
}

async fn run(State(s): State<AppState>, method: Method, uri: Uri, headers: HeaderMap, body: Bytes) -> ApiResult<Json<Value>> {
    let (_, peer, access) = authed(&s, &method, &uri, &headers, Some(&body)).await?;
    no_folders(&peer, &access)?;
    let mut req: exec::ExecRequest = parse(&body)?;
    let cwd = access.resolve(&req.cwd)?;
    if !cwd.is_dir() {
        return Err(ApiError::not_found(format!("No such folder: {}", cwd.display())));
    }
    // Peers don't choose the environment.
    req.env.clear();
    let r = s.exec.run(req, &cwd).await?;
    Ok(Json(json!(r)))
}

async fn kill(State(s): State<AppState>, method: Method, uri: Uri, headers: HeaderMap, body: Bytes) -> ApiResult<Json<Value>> {
    let (_, peer, access) = authed(&s, &method, &uri, &headers, Some(&body)).await?;
    no_folders(&peer, &access)?;
    #[derive(Deserialize)]
    struct K {
        id: String,
    }
    let k: K = parse(&body)?;
    Ok(Json(json!({ "killed": s.exec.kill(&k.id) })))
}

async fn ticket(State(s): State<AppState>, method: Method, uri: Uri, headers: HeaderMap, body: Bytes) -> ApiResult<Json<Value>> {
    let (_, peer, access) = authed(&s, &method, &uri, &headers, Some(&body)).await?;
    no_folders(&peer, &access)?;
    #[derive(Deserialize)]
    struct T {
        path: String,
    }
    let t: T = parse(&body)?;
    let path = access.resolve_for_write(&t.path)?;
    if path.is_dir() {
        return Err(ApiError::bad(format!("{} is a folder; give the file's full path.", path.display())));
    }
    let id = s.tickets.lock().await.issue(path.clone());
    let port = s.state.read().await.lan_port;
    let urls: Vec<String> = crate::pairing::urls(port)
        .into_iter()
        .map(|u| format!("{u}/v1/transfer/upload?ticket={id}"))
        .collect();
    Ok(Json(json!({ "ticket": id, "urls": urls, "path": crate::paths::display(&path) })))
}

#[derive(Deserialize)]
struct TicketQuery {
    ticket: String,
}

async fn upload(State(s): State<AppState>, Query(q): Query<TicketQuery>, body: Body) -> ApiResult<Json<Value>> {
    let ticket = s
        .tickets
        .lock()
        .await
        .take(&q.ticket)
        .ok_or_else(|| ApiError::new(StatusCode::GONE, "This upload ticket expired or was already used."))?;
    let n = transfer::receive(&ticket.path, body).await?;
    Ok(Json(json!({ "bytes": n, "path": crate::paths::display(&ticket.path) })))
}

async fn push(State(s): State<AppState>, method: Method, uri: Uri, headers: HeaderMap, body: Bytes) -> ApiResult<Json<Value>> {
    let (_, peer, access) = authed(&s, &method, &uri, &headers, Some(&body)).await?;
    no_folders(&peer, &access)?;
    let p: transfer::PushRequest = parse(&body)?;
    let path = access.resolve(&p.path)?;
    Ok(Json(json!(transfer::push(&path, &p.urls).await?)))
}

async fn app(
    State(s): State<AppState>,
    UrlPath(method_name): UrlPath<String>,
    ConnectInfo(from): ConnectInfo<SocketAddr>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Response> {
    let (_, peer, _) = authed(&s, &method, &uri, &headers, Some(&body)).await?;
    let value: Value = parse(&body)?;
    let request = crate::rpc::RpcRequest { id: String::new(), method: method_name, peer_id: Some(peer.id), address: Some(from.ip().to_string()), body: value };
    answered(s.rpc.call(request, Duration::from_secs(120)).await?)
}
