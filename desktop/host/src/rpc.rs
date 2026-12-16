//! Requests for the app itself (pairing, syncing, running a chat on this device), forwarded from the device
//! API to the desktop's web UI. The UI long-polls `/local/rpc/next` and answers on `/local/rpc/reply`,
//! so all of that logic stays in the shared TypeScript.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::{oneshot, Mutex, Notify};

use crate::{now_ms, ApiError};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RpcRequest {
    pub id: String,
    pub method: String,
    /// The paired device asking, by its peer id on this host; null for one asking to pair. The app
    /// knows what it lets each one do.
    pub peer_id: Option<String>,
    /// The address it came from, where that device may be called back.
    pub address: Option<String>,
    pub body: serde_json::Value,
}

#[derive(Deserialize)]
pub struct RpcReply {
    pub id: String,
    #[serde(default = "ok")]
    pub status: u16,
    #[serde(default)]
    pub body: serde_json::Value,
}

fn ok() -> u16 {
    200
}

#[derive(Default)]
pub struct Rpc {
    queue: Mutex<VecDeque<RpcRequest>>,
    notify: Notify,
    waiting: Mutex<HashMap<String, oneshot::Sender<RpcReply>>>,
    last_poll: AtomicU64,
}

/// How recently the UI must have polled for the app to count as open.
const ALIVE_MS: u64 = 40_000;

impl Rpc {
    pub fn app_open(&self) -> bool {
        now_ms().saturating_sub(self.last_poll.load(Ordering::Relaxed)) < ALIVE_MS
    }

    /// Sends a request to the UI and waits for its answer.
    pub async fn call(&self, mut req: RpcRequest, timeout: Duration) -> Result<RpcReply, ApiError> {
        if !self.app_open() {
            return Err(ApiError::new(
                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                "Clanker isn't open on this device. Open it (it can stay in the tray) and try again.",
            ));
        }
        req.id = crate::auth::random_hex(12);
        let (tx, rx) = oneshot::channel();
        self.waiting.lock().await.insert(req.id.clone(), tx);
        let id = req.id.clone();
        self.queue.lock().await.push_back(req);
        self.notify.notify_waiters();
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(reply)) => Ok(reply),
            _ => {
                self.waiting.lock().await.remove(&id);
                self.queue.lock().await.retain(|r| r.id != id);
                Err(ApiError::new(axum::http::StatusCode::GATEWAY_TIMEOUT, "Clanker on this device didn't answer in time."))
            }
        }
    }

    /// The next request for the UI, waiting up to `wait` for one.
    pub async fn next(&self, wait: Duration) -> Option<RpcRequest> {
        self.last_poll.store(now_ms(), Ordering::Relaxed);
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            let notified = self.notify.notified();
            if let Some(req) = self.queue.lock().await.pop_front() {
                return Some(req);
            }
            if tokio::time::timeout_at(deadline, notified).await.is_err() {
                self.last_poll.store(now_ms(), Ordering::Relaxed);
                return None;
            }
        }
    }

    pub async fn reply(&self, reply: RpcReply) -> bool {
        self.last_poll.store(now_ms(), Ordering::Relaxed);
        match self.waiting.lock().await.remove(&reply.id) {
            Some(tx) => tx.send(reply).is_ok(),
            None => false,
        }
    }
}
