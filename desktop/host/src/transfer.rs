//! Moving a file straight from one host to another, so a big file never passes through the device
//! running the agent, let alone the model's context.
//!
//! The agent's device asks the destination host for an upload ticket (a signed request), then asks
//! the source host to push the file to the destination's ticket URL. A ticket allows one upload, to
//! one path, for a few minutes, and is the only credential the source ever sees.

use std::collections::HashMap;
use std::path::PathBuf;

use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;

use crate::{now_ms, ApiError, ApiResult};

const TICKET_MS: u64 = 10 * 60 * 1000;

pub struct Ticket {
    pub path: PathBuf,
    pub expires: u64,
}

#[derive(Default)]
pub struct Tickets {
    by_id: HashMap<String, Ticket>,
}

impl Tickets {
    pub fn issue(&mut self, path: PathBuf) -> String {
        let now = now_ms();
        self.by_id.retain(|_, t| t.expires > now);
        let id = crate::auth::random_hex(24);
        self.by_id.insert(id.clone(), Ticket { path, expires: now + TICKET_MS });
        id
    }

    /// Takes a ticket: each is good for one upload.
    pub fn take(&mut self, id: &str) -> Option<Ticket> {
        let t = self.by_id.remove(id)?;
        (t.expires > now_ms()).then_some(t)
    }
}

/// Streams a request body into `path`, through a temp file so a failed upload leaves nothing.
pub async fn receive(path: &std::path::Path, body: axum::body::Body) -> ApiResult<u64> {
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let tmp = path.with_file_name(format!(
        ".{}.clanker-upload-{}",
        path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        crate::auth::random_hex(4)
    ));
    let mut file = tokio::fs::File::create(&tmp).await?;
    let mut stream = body.into_data_stream();
    let mut total = 0u64;
    loop {
        match stream.try_next().await {
            Ok(Some(chunk)) => {
                total += chunk.len() as u64;
                if let Err(e) = file.write_all(&chunk).await {
                    let _ = tokio::fs::remove_file(&tmp).await;
                    return Err(e.into());
                }
            }
            Ok(None) => break,
            Err(e) => {
                drop(file);
                let _ = tokio::fs::remove_file(&tmp).await;
                return Err(ApiError::bad(format!("Upload interrupted: {e}")));
            }
        }
    }
    file.flush().await?;
    drop(file);
    if tokio::fs::rename(&tmp, path).await.is_err() {
        let _ = tokio::fs::remove_file(path).await;
        tokio::fs::rename(&tmp, path).await?;
    }
    Ok(total)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushRequest {
    pub path: String,
    /// The destination's upload URLs (one per address it has), each with its ticket in the query.
    pub urls: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PushResult {
    pub bytes: u64,
    pub url: String,
}

/// Sends a file to the first destination URL that takes it.
pub async fn push(path: &std::path::Path, urls: &[String]) -> ApiResult<PushResult> {
    let meta = tokio::fs::metadata(path).await?;
    if meta.is_dir() {
        return Err(ApiError::bad("Transfer one file at a time; archive a folder first."));
    }
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let mut errors = Vec::new();
    for url in urls {
        if !(url.starts_with("http://") || url.starts_with("https://")) {
            continue;
        }
        let file = tokio::fs::File::open(path).await?;
        let body = reqwest::Body::wrap_stream(tokio_util::io::ReaderStream::new(file));
        match client
            .put(url)
            .header("content-length", meta.len())
            .header("content-type", "application/octet-stream")
            .body(body)
            .send()
            .await
        {
            Ok(res) if res.status().is_success() => return Ok(PushResult { bytes: meta.len(), url: url.clone() }),
            Ok(res) => {
                let status = res.status();
                let text = res.text().await.unwrap_or_default();
                // The ticket is spent or refused: other addresses would refuse it too.
                if status.as_u16() == 401 || status.as_u16() == 403 || status.as_u16() == 410 {
                    return Err(ApiError::new(status, format!("The destination refused the upload: {text}")));
                }
                errors.push(format!("{url}: HTTP {status} {text}"));
            }
            Err(e) => errors.push(format!("{url}: {e}")),
        }
    }
    Err(ApiError::new(
        axum::http::StatusCode::BAD_GATEWAY,
        format!("Couldn't reach the destination from this device. {}", errors.join("; ")),
    ))
}
