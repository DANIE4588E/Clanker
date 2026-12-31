//! The user's own WhatsApp. `WhatsApp::call` is all of it that an app sees, the same on a computer
//! (desktop/host, `/local/whatsapp/<what>`) as on a phone (desktop/whatsapp-android).

mod client;
mod media;
mod public_web;
mod store;
mod upload;

use std::collections::HashSet;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub use client::WhatsApp;

/// What went wrong, in words for the user, with the HTTP status that fits.
#[derive(Debug)]
pub struct Error {
    pub status: u16,
    pub message: String,
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    fn new(status: u16, message: impl Into<String>) -> Self {
        Self { status, message: message.into() }
    }
    fn bad(message: impl Into<String>) -> Self {
        Self::new(400, message)
    }
    fn forbidden(message: impl Into<String>) -> Self {
        Self::new(403, message)
    }
    fn not_found(message: impl Into<String>) -> Self {
        Self::new(404, message)
    }
    fn internal(message: impl Into<String>) -> Self {
        Self::new(500, message)
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Link {
    /// Link by a code typed in on the phone with this number, rather than one to scan.
    phone: Option<String>,
}

#[derive(Deserialize)]
struct Chats {
    #[serde(default)]
    query: String,
    limit: i64,
}

#[derive(Deserialize)]
struct Messages {
    chat: String,
    before: Option<i64>,
    limit: i64,
}

#[derive(Deserialize)]
struct Search {
    query: String,
    chat: Option<String>,
    limit: i64,
}

/// Without `after`, only how far things are, to listen from there on.
#[derive(Deserialize)]
struct After {
    after: Option<i64>,
    /// What was said to Clanker itself is asked for apart, so it's left out.
    #[serde(default)]
    talks: bool,
    /// What the agent is called, which is how people speak to it.
    #[serde(default = "default_name")]
    name: String,
}

/// The agent's name when an app doesn't say.
fn default_name() -> String {
    "Clanker".into()
}

#[derive(Deserialize)]
struct PictureOf {
    chat: String,
    id: String,
}

#[derive(Deserialize)]
struct Open {
    url: String,
}

fn parse<'a, T: Deserialize<'a>>(body: &'a [u8]) -> Result<T> {
    serde_json::from_slice(if body.is_empty() { b"{}" } else { body }).map_err(|e| Error::bad(format!("Bad request: {e}")))
}

fn done() -> Result<Value> {
    Ok(json!({ "ok": true }))
}

fn value(v: impl Serialize) -> Result<Value> {
    serde_json::to_value(v).map_err(|e| Error::internal(e.to_string()))
}

impl WhatsApp {
    /// Does what `what` names with a JSON body, and gives JSON back.
    pub async fn call(self: &Arc<Self>, what: &str, body: &[u8]) -> Result<Value> {
        match what {
            "status" => Ok(self.status()),
            "link" => {
                self.link(parse::<Link>(body)?.phone.as_deref()).await?;
                done()
            }
            "cancel" => {
                self.cancel().await?;
                done()
            }
            "unlink" => {
                self.unlink().await?;
                done()
            }
            "chats" => {
                let req: Chats = parse(body)?;
                value(self.read(move |db| db.chats(&req.query, req.limit.clamp(1, 200))).await?)
            }
            "messages" => {
                let req: Messages = parse(body)?;
                let mut rows = value(self.read(move |db| db.messages(&req.chat, req.before, req.limit.clamp(1, 500))).await?)?;
                if let (Some(first), Some(name)) = (rows.get_mut(0), self.profile_name().await) {
                    first["ownerName"] = json!(name);
                }
                Ok(rows)
            }
            "search" => {
                let req: Search = parse(body)?;
                value(self.read(move |db| db.search(&req.query, req.chat.as_deref(), req.limit.clamp(1, 200))).await?)
            }
            "unanswered" => {
                let req: After = parse(body)?;
                self.read(move |db| {
                    let messages = req.after.map(|after| db.unanswered(after, 200, req.talks, &req.name)).transpose()?.unwrap_or_default();
                    // A full page has more behind it.
                    let seq = if messages.len() == 200 { messages[199].seq } else { db.last_seq()? };
                    let user_at = db.user_wrote(messages.iter().map(|m| m.chat.clone()).collect::<HashSet<_>>().into_iter())?;
                    Ok(json!({ "seq": seq, "messages": messages, "userAt": user_at }))
                })
                .await
            }
            // What was said to Clanker itself, in the same way.
            "spoken" => {
                let req: After = parse(body)?;
                self.read(move |db| {
                    let messages = req.after.map(|after| db.spoken(after, 200, &req.name)).transpose()?.unwrap_or_default();
                    let seq = if messages.len() == 200 { messages[199].seq } else { db.last_seq()? };
                    Ok(json!({ "seq": seq, "messages": messages }))
                })
                .await
            }
            "picture" => {
                let req: PictureOf = parse(body)?;
                self.picture(req.chat, req.id).await
            }
            // A link someone sent, which may only lead out to the internet (see `public_web`).
            "open" => {
                let req: Open = parse(body)?;
                value(public_web::open(&req.url).await.map_err(|e| Error::bad(format!("The link couldn’t be opened: {e}.")))?)
            }
            "send" | "attachment" => self.send(parse(body)?).await,
            _ => Err(Error::not_found("There is no such WhatsApp call.")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh() -> (Arc<WhatsApp>, std::path::PathBuf) {
        static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!("clanker-whatsapp-{}-{}", std::process::id(), NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
        (WhatsApp::new(&dir), dir)
    }

    #[tokio::test]
    async fn nothing_is_linked_at_first() {
        let (wa, dir) = fresh();
        let status = wa.call("status", b"").await.unwrap();
        assert_eq!((&status["state"], &status["code"], &status["qr"]), (&json!("off"), &Value::Null, &Value::Null));
        assert!(wa.call("chats", br#"{"limit":5}"#).await.unwrap_err().message.contains("isn’t linked"));
        assert_eq!(wa.call("nonsense", b"").await.unwrap_err().status, 404);
        // Nothing to wake, and nothing is made on disk for it.
        wa.wake().await;
        assert!(!dir.exists());
    }

    #[tokio::test]
    async fn a_number_that_cant_be_right_starts_nothing() {
        let (wa, dir) = fresh();
        for phone in ["", "91234", "0065 9123 4567", "not a number"] {
            let e = wa.call("link", json!({ "phone": phone }).to_string().as_bytes()).await.unwrap_err();
            assert!(e.status == 400 && e.message.contains("country code"), "{phone}: {}", e.message);
        }
        assert_eq!(wa.call("status", b"").await.unwrap()["state"], "off");
        assert!(!dir.exists());
    }

    /// Needs the internet, and asks WhatsApp for real codes without linking anything:
    /// `CLANKER_TEST_PHONE=+... cargo test -p clanker-whatsapp -- --ignored gives_a_code`.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn gives_a_code() {
        let (wa, dir) = fresh();
        let phone = std::env::var("CLANKER_TEST_PHONE").ok();
        wa.call("link", json!({ "phone": phone }).to_string().as_bytes()).await.unwrap();
        let which = if phone.is_some() { "code" } else { "qr" };
        for _ in 0..60 {
            let s = wa.call("status", b"").await.unwrap();
            assert!(s["error"].is_null(), "{s}");
            if s[which].is_string() {
                wa.call("cancel", b"").await.unwrap();
                assert_eq!(wa.call("status", b"").await.unwrap()["state"], "off");
                let _ = std::fs::remove_dir_all(dir);
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        }
        panic!("no code came");
    }
}
