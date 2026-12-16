//! The link between the app's pages: one *engine*, the desktop app's own page, and any number of
//! *clients*, the web version open in browser tabs.
//!
//! Clanker's logic is the shared TypeScript, so what does the work is a page: the desktop window's,
//! which keeps running while the window is hidden. The web version doesn't run a second copy of it.
//! It shows the engine's state, kept current by patches, and asks the engine to do things (send a
//! message, stop a reply). This module only carries those messages (src/platform/link.ts speaks them):
//!
//! - The engine holds a WebSocket. It gets `call`, `patch` and `left` messages from here, and sends
//!   frames for clients (one, or all but one) and replies to calls.
//! - A client joins with a request, then reads its messages from a WebSocket, or all that are waiting
//!   at once (`drain`), which a page can do synchronously. Each has a number, so one read both ways is
//!   handled once. A client calls the engine with a request that's answered when the engine replies.
//!
//! The engine's frames are handled in order, so once a call returns, what it changed is already
//! waiting to be drained.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::extract::ws::{Message, WebSocket};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, watch};

use crate::auth::random_hex;

/// A client without a socket for this long is gone: its tab closed, or never got as far as opening one.
const CLIENT_GRACE: Duration = Duration::from_secs(30);
/// A client this far behind (a tab the browser froze) is dropped rather than buffered for without
/// end. It joins again, with a fresh copy of the state, when it wakes.
const MAX_BACKLOG: usize = 64 * 1024 * 1024;

#[derive(Default)]
pub struct Link {
    inner: Mutex<Inner>,
    /// Counts engines connecting, for clients that arrive while the app is still starting.
    engines: watch::Sender<u64>,
}

#[derive(Default)]
struct Inner {
    engine: Option<(u64, mpsc::UnboundedSender<String>)>,
    epoch: u64,
    clients: HashMap<String, Client>,
    calls: HashMap<String, oneshot::Sender<Value>>,
}

struct Client {
    log: VecDeque<(u64, Arc<str>)>,
    bytes: usize,
    /// The number of the newest message, watched by the client's socket.
    newest: watch::Sender<u64>,
    sockets: usize,
    seen: Instant,
}

/// What the engine sends: a message for clients (`to` one, or all `except` one), or the reply to a call.
#[derive(Deserialize)]
struct EngineFrame {
    #[serde(default)]
    to: Option<String>,
    #[serde(default)]
    except: Option<String>,
    #[serde(default)]
    m: Option<Value>,
    #[serde(default)]
    reply: Option<String>,
    #[serde(default)]
    v: Value,
}

#[derive(Debug, PartialEq, Eq)]
pub enum LinkError {
    /// The desktop app's page isn't running (starting, or reloading).
    NoEngine,
    /// The client was dropped; it has to join again.
    Gone,
    Timeout,
}

impl Inner {
    fn push(&mut self, id: &str, text: &Arc<str>) {
        let Some(c) = self.clients.get_mut(id) else { return };
        if c.bytes + text.len() > MAX_BACKLOG {
            self.drop_client(id);
            return;
        }
        let n = *c.newest.borrow() + 1;
        c.bytes += text.len();
        c.log.push_back((n, text.clone()));
        c.newest.send_replace(n);
    }

    fn push_all(&mut self, message: &Value, except: Option<&str>) {
        let text: Arc<str> = message.to_string().into();
        let ids: Vec<String> = self.clients.keys().filter(|id| Some(id.as_str()) != except).cloned().collect();
        for id in ids {
            self.push(&id, &text);
        }
    }

    fn drop_client(&mut self, id: &str) {
        if self.clients.remove(id).is_some() {
            self.to_engine(json!({ "t": "left", "from": id }));
        }
    }

    fn to_engine(&self, message: Value) -> bool {
        self.engine.as_ref().is_some_and(|(_, tx)| tx.send(message.to_string()).is_ok())
    }

    /// Forgets the messages a client has handled, and returns the rest.
    fn after(&mut self, id: &str, after: u64) -> Option<Vec<(u64, Arc<str>)>> {
        let c = self.clients.get_mut(id)?;
        c.seen = Instant::now();
        while c.log.front().is_some_and(|(n, _)| *n <= after) {
            if let Some((_, text)) = c.log.pop_front() {
                c.bytes -= text.len();
            }
        }
        Some(c.log.iter().cloned().collect())
    }
}

/// `[number, message]`, built by hand as the message is JSON text already.
fn numbered((n, text): &(u64, Arc<str>)) -> String {
    format!("[{n},{text}]")
}

impl Link {
    pub fn engine_up(&self) -> bool {
        self.inner.lock().unwrap().engine.is_some()
    }

    /// Waits for the engine to be connected; false when it isn't in time.
    pub async fn wait_engine(&self, wait: Duration) -> bool {
        let mut engines = self.engines.subscribe();
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            if self.engine_up() {
                return true;
            }
            if !matches!(tokio::time::timeout_at(deadline, engines.changed()).await, Ok(Ok(()))) {
                return self.engine_up();
            }
        }
    }

    /// Adds a client. Messages for it are kept from now on, so it misses none before its socket opens.
    pub fn join(self: &Arc<Self>) -> Result<String, LinkError> {
        let id = random_hex(12);
        {
            let mut inner = self.inner.lock().unwrap();
            if inner.engine.is_none() {
                return Err(LinkError::NoEngine);
            }
            let client = Client { log: VecDeque::new(), bytes: 0, newest: watch::Sender::new(0), sockets: 0, seen: Instant::now() };
            inner.clients.insert(id.clone(), client);
        }
        self.sweep_later(&id);
        Ok(id)
    }

    fn sweep_later(self: &Arc<Self>, id: &str) {
        let link = self.clone();
        let id = id.to_string();
        tokio::spawn(async move {
            // A client that's reading without a socket (a page still starting) is given longer.
            loop {
                tokio::time::sleep(CLIENT_GRACE + Duration::from_secs(1)).await;
                let mut inner = link.inner.lock().unwrap();
                match inner.clients.get(&id) {
                    Some(c) if c.sockets == 0 && c.seen.elapsed() < CLIENT_GRACE => continue,
                    Some(c) if c.sockets == 0 => inner.drop_client(&id),
                    _ => {}
                }
                return;
            }
        });
    }

    /// The messages waiting for a client past the last one it handled, as a JSON array.
    pub fn drain(&self, id: &str, after: u64) -> Result<String, LinkError> {
        let waiting = self.inner.lock().unwrap().after(id, after).ok_or(LinkError::Gone)?;
        Ok(format!("[{}]", waiting.iter().map(numbered).collect::<Vec<_>>().join(",")))
    }

    /// Passes a client's message on to the engine without waiting for anything.
    pub fn send(&self, id: &str, mut message: Value) -> Result<(), LinkError> {
        let mut inner = self.inner.lock().unwrap();
        inner.clients.get_mut(id).ok_or(LinkError::Gone)?.seen = Instant::now();
        message["from"] = json!(id);
        if inner.to_engine(message) {
            Ok(())
        } else {
            Err(LinkError::NoEngine)
        }
    }

    /// Sends a client's call to the engine and waits for the reply: `{ ok, v }` or `{ ok: false, error }`.
    pub async fn call(&self, id: &str, mut message: Value, wait: Option<Duration>) -> Result<Value, LinkError> {
        let call = random_hex(12);
        let (tx, rx) = oneshot::channel();
        self.inner.lock().unwrap().calls.insert(call.clone(), tx);
        message["t"] = json!("call");
        message["call"] = json!(call);
        let sent = self.send(id, message);
        let result = match (sent, wait) {
            (Err(e), _) => Err(e),
            (Ok(()), None) => rx.await.map_err(|_| LinkError::NoEngine),
            (Ok(()), Some(wait)) => match tokio::time::timeout(wait, rx).await {
                Ok(reply) => reply.map_err(|_| LinkError::NoEngine),
                Err(_) => Err(LinkError::Timeout),
            },
        };
        self.inner.lock().unwrap().calls.remove(&call);
        result
    }

    /// Runs the engine's socket. A page that reloaded takes over from the one before it.
    pub async fn engine(&self, mut socket: WebSocket) {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let epoch = {
            let mut inner = self.inner.lock().unwrap();
            inner.epoch += 1;
            // Calls the last page was working on went with it.
            inner.calls.clear();
            inner.engine = Some((inner.epoch, tx));
            // Clients take a fresh copy of the state: this page knows nothing of them yet.
            inner.push_all(&json!({ "t": "engine", "up": true }), None);
            inner.epoch
        };
        self.engines.send_modify(|n| *n += 1);
        loop {
            tokio::select! {
                out = rx.recv() => match out {
                    Some(text) => if socket.send(Message::Text(text.into())).await.is_err() { break },
                    // Another engine took over: this one is told, so it doesn't come back for it.
                    None => {
                        let _ = socket.send(Message::Text(r#"{"t":"replaced"}"#.into())).await;
                        break;
                    }
                },
                frame = socket.recv() => match frame {
                    Some(Ok(Message::Text(text))) => self.frame(epoch, &text),
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    Some(Ok(_)) => {}
                },
            }
        }
        let mut inner = self.inner.lock().unwrap();
        if inner.engine.as_ref().is_some_and(|(e, _)| *e == epoch) {
            inner.engine = None;
            inner.calls.clear();
            inner.push_all(&json!({ "t": "engine", "up": false }), None);
        }
    }

    fn frame(&self, epoch: u64, text: &str) {
        let Ok(f) = serde_json::from_str::<EngineFrame>(text) else { return };
        let mut inner = self.inner.lock().unwrap();
        if inner.epoch != epoch {
            return;
        }
        if let Some(m) = &f.m {
            match &f.to {
                Some(id) => inner.push(id, &m.to_string().into()),
                None => inner.push_all(m, f.except.as_deref()),
            }
        }
        if let Some(tx) = f.reply.and_then(|id| inner.calls.remove(&id)) {
            let _ = tx.send(f.v);
        }
    }

    /// Runs a client's socket: sends what's waiting past `after`, then messages as they come. The
    /// client answers with the number of the last one it handled.
    pub async fn client(self: &Arc<Self>, id: String, after: u64, mut socket: WebSocket) {
        let mut newest = {
            let mut inner = self.inner.lock().unwrap();
            let Some(c) = inner.clients.get_mut(&id) else { return };
            c.sockets += 1;
            c.newest.subscribe()
        };
        let mut sent = after;
        'socket: loop {
            newest.borrow_and_update();
            let waiting: Vec<_> = match self.inner.lock().unwrap().after(&id, 0) {
                Some(all) => all.into_iter().filter(|(n, _)| *n > sent).collect(),
                None => break,
            };
            for message in &waiting {
                sent = message.0;
                if socket.send(Message::Text(numbered(message).into())).await.is_err() {
                    break 'socket;
                }
            }
            tokio::select! {
                changed = newest.changed() => if changed.is_err() { break },
                frame = socket.recv() => match frame {
                    Some(Ok(Message::Text(text))) => if let Ok(n) = text.parse::<u64>() {
                        let _ = self.inner.lock().unwrap().after(&id, n);
                    },
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    Some(Ok(_)) => {}
                },
            }
        }
        if let Some(c) = self.inner.lock().unwrap().clients.get_mut(&id) {
            c.sockets -= 1;
            c.seen = Instant::now();
        }
        self.sweep_later(&id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A link with an engine whose socket is the returned channel.
    fn with_engine() -> (Arc<Link>, mpsc::UnboundedReceiver<String>) {
        let link = Arc::new(Link::default());
        let (tx, rx) = mpsc::unbounded_channel();
        {
            let mut inner = link.inner.lock().unwrap();
            inner.epoch = 1;
            inner.engine = Some((1, tx));
        }
        (link, rx)
    }

    #[tokio::test]
    async fn refuses_clients_without_an_engine() {
        let link = Arc::new(Link::default());
        assert_eq!(link.join(), Err(LinkError::NoEngine));
        assert!(!link.wait_engine(Duration::from_millis(10)).await);
    }

    #[tokio::test]
    async fn drains_what_is_past_the_last_handled() {
        let (link, _rx) = with_engine();
        let a = link.join().unwrap();
        let b = link.join().unwrap();
        link.frame(1, &json!({ "m": { "x": 1 } }).to_string());
        link.frame(1, &json!({ "m": { "x": 2 }, "except": a }).to_string());
        link.frame(1, &json!({ "m": { "x": 3 }, "to": a }).to_string());
        assert_eq!(link.drain(&a, 0).unwrap(), r#"[[1,{"x":1}],[2,{"x":3}]]"#);
        assert_eq!(link.drain(&a, 1).unwrap(), r#"[[2,{"x":3}]]"#);
        // Handled messages are gone for good.
        assert_eq!(link.drain(&a, 0).unwrap(), r#"[[2,{"x":3}]]"#);
        assert_eq!(link.drain(&b, 0).unwrap(), r#"[[1,{"x":1}],[2,{"x":2}]]"#);
        assert_eq!(link.drain("nobody", 0), Err(LinkError::Gone));
    }

    #[tokio::test]
    async fn a_call_gets_its_reply_after_the_changes_before_it() {
        let (link, mut rx) = with_engine();
        let id = link.join().unwrap();
        let engine = link.clone();
        tokio::spawn(async move {
            let got: Value = serde_json::from_str(&rx.recv().await.unwrap()).unwrap();
            assert_eq!(got["t"], "call");
            engine.frame(1, &json!({ "m": { "changed": true } }).to_string());
            engine.frame(1, &json!({ "reply": got["call"], "v": { "ok": true, "v": got["args"][0] } }).to_string());
        });
        let reply = link.call(&id, json!({ "name": "echo", "args": [7] }), Some(Duration::from_secs(5))).await.unwrap();
        assert_eq!(reply, json!({ "ok": true, "v": 7 }));
        assert_eq!(link.drain(&id, 0).unwrap(), r#"[[1,{"changed":true}]]"#);
    }

    #[tokio::test]
    async fn a_call_ends_when_the_engine_never_answers() {
        let (link, _rx) = with_engine();
        let id = link.join().unwrap();
        assert_eq!(link.call(&id, json!({}), Some(Duration::from_millis(20))).await, Err(LinkError::Timeout));
        assert!(link.inner.lock().unwrap().calls.is_empty());
    }
}
