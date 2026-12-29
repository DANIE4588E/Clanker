//! The user's own WhatsApp, linked the way WhatsApp Web is: by a QR code scanned on their phone.
//!
//! WhatsApp has no official API for personal chats. This is an unofficial client, which its terms
//! don't allow; the app says so before linking. Nothing connects until the user links it.
//!
//! The keys and the messages stay in `<data>/whatsapp`. Unlinking deletes both.

use std::path::PathBuf;
use std::sync::{mpsc, Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Mutex;
use whatsapp_rust::prelude::*;
use whatsapp_rust::wacore::proto_helpers::MessageExt;
use whatsapp_rust::wacore::store::device::DevicePropsOverride;
use whatsapp_rust::wacore::types::events::{EventHandler, InboundMessage};
use whatsapp_rust::wacore_binary::jid::JidExt;
use whatsapp_rust::waproto::whatsapp as wa;

use crate::whatsapp_media::{self, picture};
use crate::whatsapp_store::{by_clanker, outgoing, NewMessage, SentAs, Store};
use crate::{now_ms, ApiError, ApiResult};

const SEND_TIMEOUT: Duration = Duration::from_secs(45);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LinkState {
    #[default]
    Off,
    Starting,
    /// Waiting for the phone to scan the code.
    Qr,
    Connected,
    Reconnecting,
    /// The phone or WhatsApp ended the link.
    LoggedOut,
    Error,
}

#[derive(Default)]
struct Status {
    state: LinkState,
    /// What the code to scan says, and until when.
    qr: Option<(String, Instant)>,
    account: Option<String>,
    error: Option<String>,
    /// How much of the history came over, 0 to 100.
    history: Option<u32>,
}

type SharedStatus = Arc<StdMutex<Status>>;
type SharedStore = Arc<StdMutex<Option<Store>>>;

pub struct WhatsApp {
    dir: PathBuf,
    status: SharedStatus,
    store: SharedStore,
    bot: Mutex<Option<BotHandle>>,
    /// One message goes out at a time, so the checks before each see the one before it.
    sending: Mutex<()>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Send {
    /// The same for every try at one message, so it can't go out twice.
    pub key: String,
    pub chat: String,
    pub text: String,
    pub attachment: Option<crate::whatsapp_upload::Attachment>,
    /// The message it answers. Without the user's say, that's the only kind there is.
    #[serde(default)]
    pub answers: Option<String>,
    /// The user didn't see it first.
    #[serde(default)]
    pub auto: bool,
    /// With `auto`: Clanker was spoken to, rather than answering for the user.
    #[serde(default)]
    pub talk: bool,
    #[serde(default)]
    pub mentions: Vec<String>,
}

fn failed(e: impl std::fmt::Display) -> ApiError {
    ApiError::internal(format!("WhatsApp: {e}"))
}

impl WhatsApp {
    pub fn new(data_dir: &std::path::Path) -> Arc<Self> {
        Arc::new(Self {
            dir: data_dir.join("whatsapp"),
            status: Default::default(),
            store: Default::default(),
            bot: Default::default(),
            sending: Default::default(),
        })
    }

    fn linked_mark(&self) -> PathBuf {
        self.dir.join("linked")
    }

    /// Connects again at launch, if it was linked.
    pub fn resume(self: &Arc<Self>) {
        if !self.linked_mark().exists() {
            return;
        }
        let this = self.clone();
        tokio::spawn(async move {
            if let Err(e) = this.link().await {
                eprintln!("clanker-host: WhatsApp didn't start: {}", e.message);
            }
        });
    }

    pub async fn profile_name(&self) -> Option<String> {
        self.bot.lock().await.as_ref().map(|b| b.client().push_name()).filter(|n| !n.trim().is_empty())
    }

    pub fn status(&self) -> Value {
        let s = self.status.lock().unwrap();
        let count = self.store.lock().unwrap().as_ref().and_then(|d| d.count().ok()).unwrap_or(0);
        let qr = s.qr.as_ref().filter(|(_, until)| *until > Instant::now());
        json!({
            "state": s.state,
            "qr": qr.map(|(code, _)| code),
            "account": s.account,
            "error": s.error,
            "history": s.history,
            "messages": count,
        })
    }

    /// Starts the client: with a code to scan the first time, straight away after that.
    pub async fn link(self: &Arc<Self>) -> ApiResult<()> {
        let mut bot = self.bot.lock().await;
        let state = self.status.lock().unwrap().state;
        if bot.is_some() && matches!(state, LinkState::Starting | LinkState::Qr | LinkState::Connected | LinkState::Reconnecting) {
            return Ok(());
        }
        if let Some(old) = bot.take() {
            let _ = old.shutdown().await;
        }
        // Keys of a link that ended are no use, and would keep a new code from being made.
        if state == LinkState::LoggedOut || !self.linked_mark().exists() {
            self.remove_session().await?;
        }
        *self.status.lock().unwrap() = Status { state: LinkState::Starting, ..Default::default() };
        match self.start().await {
            Ok(handle) => {
                *bot = Some(handle);
                Ok(())
            }
            Err(e) => {
                *self.status.lock().unwrap() = Status { state: LinkState::Error, error: Some(e.to_string()), ..Default::default() };
                Err(failed(e))
            }
        }
    }

    async fn start(&self) -> anyhow::Result<BotHandle> {
        std::fs::create_dir_all(&self.dir)?;
        {
            let mut store = self.store.lock().unwrap();
            if store.is_none() {
                *store = Some(Store::open(&self.dir.join("messages.db"))?);
            }
        }
        let backend = SqliteStore::open(self.dir.join("session.db").to_string_lossy().as_ref()).await?;
        // Its handler must return at once, so a thread of its own writes things down, in order.
        let (tx, rx) = mpsc::channel::<Arc<Event>>();
        let sink = Sink { status: self.status.clone(), store: self.store.clone(), linked: self.linked_mark(), me: Vec::new() };
        std::thread::Builder::new().name("whatsapp".into()).spawn(move || sink.run(rx))?;
        let bot = Bot::builder()
            .with_backend(backend)
            .with_device_props(DevicePropsOverride::new().with_os("Clanker"))
            .with_event_handler(Forward(StdMutex::new(tx)))
            .build()
            .await?;
        Ok(bot.spawn())
    }

    /// Stops waiting for a code to be scanned. A link that was made stays.
    pub async fn cancel(&self) -> ApiResult<()> {
        let mut bot = self.bot.lock().await;
        if self.linked_mark().exists() {
            return Ok(());
        }
        if let Some(handle) = bot.take() {
            let _ = handle.shutdown().await;
        }
        *self.status.lock().unwrap() = Status::default();
        self.remove_session().await
    }

    /// Takes this computer off the phone's linked devices and deletes everything kept here.
    pub async fn unlink(&self) -> ApiResult<()> {
        let mut bot = self.bot.lock().await;
        if let Some(handle) = bot.take() {
            // Without a connection the phone still lists it, until the user removes it there.
            let _ = tokio::time::timeout(Duration::from_secs(10), handle.client().logout()).await;
            let _ = handle.shutdown().await;
        }
        self.store.lock().unwrap().take();
        let _ = std::fs::remove_file(self.linked_mark());
        *self.status.lock().unwrap() = Status::default();
        remove(self.dir.clone()).await
    }

    async fn remove_session(&self) -> ApiResult<()> {
        let _ = std::fs::remove_file(self.linked_mark());
        for name in ["session.db", "session.db-wal", "session.db-shm"] {
            let file = self.dir.join(name);
            if file.exists() {
                remove(file).await?;
            }
        }
        Ok(())
    }

    /// Reads the store away from the async threads.
    pub async fn read<T: std::marker::Send + 'static>(
        &self,
        f: impl FnOnce(&Store) -> rusqlite::Result<T> + std::marker::Send + 'static,
    ) -> ApiResult<T> {
        let store = self.store.clone();
        tokio::task::spawn_blocking(move || {
            let guard = store.lock().unwrap();
            let db = guard.as_ref().ok_or_else(|| ApiError::bad("WhatsApp isn’t linked on this computer. The user can link it under Plugins."))?;
            f(db).map_err(failed)
        })
        .await
        .map_err(failed)?
    }

    /// The picture in a message, fetched from WhatsApp now.
    pub async fn picture(&self, chat: String, id: String) -> ApiResult<Value> {
        let (kind, data) = self
            .read(move |db| db.picture(&chat, &id))
            .await?
            .ok_or_else(|| ApiError::not_found("That message has no picture kept here. Ones that came before Clanker could look at pictures have none."))?;
        let client = {
            let bot = self.bot.lock().await;
            let connected = self.status.lock().unwrap().state == LinkState::Connected;
            bot.as_ref().filter(|_| connected).map(|b| b.client())
        };
        let (jpeg, small) =
            whatsapp_media::fetch(client.as_deref(), &data).await.map_err(|e| ApiError::bad(format!("The picture couldn’t be fetched: {e}.")))?;
        Ok(json!({ "kind": kind, "jpeg": jpeg.jpeg, "width": jpeg.width, "height": jpeg.height, "small": small }))
    }

    /// Sends a message, always with the prefix. One the user didn't see has to pass `may_answer`, or `may_talk`.
    pub async fn send(&self, m: Send) -> ApiResult<Value> {
        let text = outgoing(&m.text).map_err(ApiError::bad)?;
        if m.key.trim().is_empty() {
            return Err(ApiError::bad("A message needs a key."));
        }
        if m.attachment.is_some() && (m.auto || text.chars().count() > 1024) {
            return Err(ApiError::bad("Attachments need an explicit send and a caption up to 1024 characters including Clanker:."));
        }
        let _one = self.sending.lock().await;
        let asked = m.chat.clone();
        let chat = self
            .read(move |db| db.knows(&asked))
            .await?
            .ok_or_else(|| ApiError::not_found("There is no such WhatsApp chat. Find it with whatsapp_chats."))?;
        let client = {
            let bot = self.bot.lock().await;
            let connected = self.status.lock().unwrap().state == LinkState::Connected;
            bot.as_ref().filter(|_| connected).map(|b| b.client()).ok_or_else(|| ApiError::bad("WhatsApp isn’t connected right now. Nothing was sent."))?
        };
        let to: Jid = chat.parse().map_err(|_| ApiError::bad("That isn’t a chat that can be written to."))?;

        let now = now_ms() as i64;
        let (key, to_chat, answers) = (m.key.clone(), chat.clone(), m.answers.clone());
        let sent_as = match (m.auto, m.talk) {
            (false, _) => SentAs::Asked,
            (true, false) => SentAs::ForUser,
            (true, true) => SentAs::Talk,
        };
        let mentions = m.mentions.clone();
        let body = text.clone();
        let allowed = self
            .read(move |db| {
                if sent_as != SentAs::Asked {
                    let Some(id) = answers.as_deref() else { return Ok(Err("An automatic message has to answer one.".to_string())) };
                    let may = if sent_as == SentAs::Talk { db.may_talk(&to_chat, id, now)? } else { db.may_answer(&to_chat, id, now)? };
                    if let Err(why) = may {
                        return Ok(Err(why));
                    }
                }
                if !mentions.is_empty() {
                    let recent = db.messages(&to_chat, None, 200)?;
                    if !valid_tags(&body, &mentions, &recent) {
                        return Ok(Err("Unknown group mention. Read the chat again before tagging someone.".into()));
                    }
                }
                Ok(if db.begin_send(&key, &to_chat, answers.as_deref(), sent_as, now)? {
                    Ok(())
                } else {
                    Err("This message was already sent, or may have been. Read the chat before trying again.".to_string())
                })
            })
            .await?;
        allowed.map_err(ApiError::forbidden)?;

        let wire = match m.attachment {
            Some(file) => file.upload(&client, &text, &m.mentions).await.map_err(ApiError::bad)?,
            None => outgoing_message(&text, &m.mentions),
        };
        let stored = describe(&wire).unwrap_or_else(|| text.clone());
        let photo = picture(&wire);
        // A failure here may come after it left, so the key stays used.
        let sent = tokio::time::timeout(SEND_TIMEOUT, client.send_message(to, wire))
            .await
            .map_err(|_| failed("No answer in time, so the message may or may not have gone out. Read the chat before trying again."))?
            .map_err(|e| failed(format!("{e}. The message may not have gone out.")))?;
        let id = sent.message_id.to_string();
        let me = client.pn().map(|j| j.to_non_ad().to_string()).unwrap_or_default();
        let mut guard = self.store.lock().unwrap();
        if let Some(db) = guard.as_mut() {
            let _ = db.end_send(&m.key, &id);
            let _ = db.add(&[NewMessage { id: id.clone(), chat, sender: me, mentions: m.mentions, from_me: true, at: now, text: stored, picture: photo, live: true, ..Default::default() }]);
        }
        Ok(json!({ "id": id, "text": text }))
    }
}

/// Deletes a file or folder that a client just closed, which Windows may hold for a moment longer.
async fn remove(path: PathBuf) -> ApiResult<()> {
    for _ in 0..30 {
        let done = if path.is_dir() { std::fs::remove_dir_all(&path) } else { std::fs::remove_file(&path) };
        match done {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(_) => tokio::time::sleep(Duration::from_millis(200)).await,
        }
    }
    Err(ApiError::internal(format!("Couldn’t delete {}. Close Clanker and delete it by hand.", path.display())))
}

struct Forward(StdMutex<mpsc::Sender<Arc<Event>>>);

impl EventHandler for Forward {
    fn handle_event(&self, event: Arc<Event>) {
        let _ = self.0.lock().unwrap().send(event);
    }
}

/// Writes down what the client reports.
struct Sink {
    status: SharedStatus,
    store: SharedStore,
    linked: PathBuf,
    /// The user's own ids, for telling when someone means them.
    me: Vec<String>,
}

impl Sink {
    fn run(mut self, rx: mpsc::Receiver<Arc<Event>>) {
        // After a restart nothing says who the user is until they write something.
        if let Ok(number) = std::fs::read_to_string(self.linked.with_file_name("account")) {
            self.is_me(number.trim());
        }
        while let Ok(event) = rx.recv() {
            self.on(&event);
        }
    }

    fn set(&self, f: impl FnOnce(&mut Status)) {
        f(&mut self.status.lock().unwrap());
    }

    fn write(&self, f: impl FnOnce(&mut Store) -> rusqlite::Result<()>) {
        if let Some(db) = self.store.lock().unwrap().as_mut() {
            if let Err(e) = f(db) {
                eprintln!("clanker-host: WhatsApp messages weren't saved: {e}");
            }
        }
    }

    fn on(&mut self, event: &Event) {
        match event {
            Event::PairingQrCode(q) => self.set(|s| {
                s.state = LinkState::Qr;
                s.qr = Some((q.code.to_string(), Instant::now() + q.timeout));
            }),
            Event::PairingQrCodesExhausted(_) => self.set(|s| {
                *s = Status { state: LinkState::Error, error: Some("No one scanned the code in time.".into()), ..Default::default() }
            }),
            Event::PairSuccess(p) => {
                let _ = std::fs::write(&self.linked, "");
                // Another number's messages aren't this one's.
                let whose = self.linked.with_file_name("account");
                if std::fs::read_to_string(&whose).is_ok_and(|old| old != p.id.user.to_string()) {
                    self.write(|db| db.clear());
                }
                let _ = std::fs::write(&whose, p.id.user.to_string());
                self.set(|s| {
                    s.state = LinkState::Starting;
                    s.qr = None;
                    s.account = Some(format!("+{}", p.id.user));
                });
                self.knows_me(&p.id, Some(&p.lid));
                let (pn, lid) = (p.id.to_non_ad().to_string(), p.lid.to_non_ad().to_string());
                self.write(|db| db.link_ids(&lid, &pn));
                self.is_me(&p.id.user.to_string());
            }
            Event::PairError(p) => self.set(|s| *s = Status { state: LinkState::Error, error: Some(p.error.clone()), ..Default::default() }),
            Event::Connected(_) => self.set(|s| {
                s.state = LinkState::Connected;
                s.qr = None;
                s.error = None;
            }),
            Event::Disconnected(_) => self.set(|s| {
                if s.state == LinkState::Connected {
                    s.state = LinkState::Reconnecting;
                }
            }),
            Event::StreamReplaced(_) => self.set(|s| {
                s.state = LinkState::Error;
                s.error = Some("Another copy of Clanker is using this link.".into());
            }),
            Event::TemporaryBan(b) => self.set(|s| {
                s.state = LinkState::Error;
                s.error = Some(format!("WhatsApp suspended this account for {} hours. Unlink Clanker before using it again.", b.expire.as_secs().div_ceil(3600)));
            }),
            Event::ClientOutdated(_) => self.set(|s| {
                s.state = LinkState::Error;
                s.error = Some("WhatsApp no longer accepts this version. Update Clanker.".into());
            }),
            Event::LoggedOut(_) => {
                let _ = std::fs::remove_file(&self.linked);
                self.set(|s| *s = Status { state: LinkState::LoggedOut, error: Some("The link was ended from the phone or by WhatsApp.".into()), ..Default::default() });
            }
            Event::Messages(batch) => {
                for m in batch.iter() {
                    self.on_message(m);
                }
            }
            Event::HistorySync(h) => self.on_history(h),
            Event::ContactUpdate(c) => {
                let name = c.action.full_name.as_deref().or(c.action.first_name.as_deref()).unwrap_or_default().to_string();
                let (id, pn, lid) = (c.jid.to_non_ad().to_string(), c.action.pn_jid.clone(), c.action.lid_jid.clone());
                self.write(|db| {
                    if let Some(pn) = pn.as_deref().or(id.ends_with("@s.whatsapp.net").then_some(id.as_str())) {
                        db.link_ids(lid.as_deref().unwrap_or(&id), pn)?;
                    }
                    db.set_name(&id, &name, 2)
                });
            }
            _ => {}
        }
    }

    /// Names the user's own chat, and learns their other id along with the number.
    fn is_me(&mut self, number: &str) {
        let mut ids = Vec::new();
        self.write(|db| {
            ids = db.set_me(&format!("{number}@s.whatsapp.net"))?;
            Ok(())
        });
        ids.retain(|id| !self.me.contains(id));
        self.me.extend(ids);
    }

    fn knows_me(&mut self, pn: &Jid, lid: Option<&Jid>) {
        for id in [Some(pn), lid].into_iter().flatten() {
            let id = id.to_non_ad().to_string();
            if !self.me.contains(&id) {
                self.me.push(id);
            }
        }
    }

    fn on_message(&mut self, m: &InboundMessage) {
        let src = &m.info.source;
        if m.info.is_status_stanza || src.chat.is_status_broadcast() || src.chat.is_newsletter() || src.chat.is_broadcast_list() {
            return;
        }
        if src.is_from_me {
            self.knows_me(&src.sender, src.sender_alt.as_ref());
        }
        let chat = src.chat.to_non_ad();
        let sender = src.sender.to_non_ad();
        let mut pairs = Vec::new();
        // Which of the two ids is the number's differs by chat.
        let other = if src.is_from_me { (&chat, src.recipient_alt.as_ref()) } else { (&sender, src.sender_alt.as_ref()) };
        if let (id, Some(alt)) = other {
            let alt = alt.to_non_ad();
            match (id.is_lid(), alt.is_lid()) {
                (true, false) => pairs.push((id.to_string(), alt.to_string())),
                (false, true) => pairs.push((alt.to_string(), id.to_string())),
                _ => {}
            }
        }
        let chat_id = chat.to_string();
        if let Some(p) = m.message.get_base_message().protocol_message.as_option() {
            let Some(id) = p.key.as_option().and_then(|k| k.id.clone()) else { return };
            let edited = p.edited_message.as_option().and_then(describe);
            let revoked = p.r#type == Some(wa::message::protocol_message::Type::REVOKE);
            self.write(|db| match edited {
                Some(text) => db.edit(&chat_id, &id, &text),
                None if revoked => db.delete(&chat_id, &id),
                None => Ok(()),
            });
            return;
        }
        let Some(text) = describe(&m.message) else { return };
        let push = m.info.push_name.to_string();
        let row = NewMessage {
            id: m.info.id.to_string(),
            chat: chat_id,
            sender: sender.to_string(),
            sender_name: (!push.is_empty()).then(|| push.clone()),
            from_me: src.is_from_me,
            at: m.info.timestamp.as_millis(),
            mentions: tags(&m.message),
            mentions_me: self.means_me(&m.message),
            to_clanker: self.answers_clanker(&m.message),
            picture: picture(&m.message),
            text,
            live: true,
        };
        self.write(|db| {
            for (lid, pn) in &pairs {
                db.link_ids(lid, pn)?;
            }
            if !row.from_me {
                db.set_name(&row.sender, &push, 1)?;
            }
            db.add(&[row])
        });
    }

    /// Mentioned by name, or answered.
    fn means_me(&self, m: &wa::Message) -> bool {
        let Some(ctx) = context(m) else { return false };
        ctx.mentioned_jid.iter().any(|j| self.is_mine(j)) || ctx.participant.as_deref().is_some_and(|p| self.is_mine(p))
    }

    /// It quotes something Clanker wrote from this account.
    fn answers_clanker(&self, m: &wa::Message) -> bool {
        let Some(ctx) = context(m) else { return false };
        ctx.participant.as_deref().is_some_and(|p| self.is_mine(p)) && ctx.quoted_message.as_option().and_then(describe).is_some_and(|t| by_clanker(&t))
    }

    fn is_mine(&self, id: &str) -> bool {
        self.me.iter().any(|mine| bare(mine) == bare(id))
    }

    fn on_history(&mut self, h: &whatsapp_rust::wacore::types::events::LazyHistorySync) {
        let mut stream = h.stream();
        while let Ok(Some(c)) = stream.next_conversation() {
            if c.id.ends_with("@newsletter") || c.id.ends_with("@broadcast") {
                continue;
            }
            let group = c.id.ends_with("@g.us");
            let rows: Vec<NewMessage> = c.messages.iter().filter_map(|m| m.message.as_option()).filter_map(|w| past(&c.id, w)).collect();
            let name = c.name.clone().or(c.display_name.clone()).unwrap_or_default();
            self.write(|db| {
                if !group {
                    let pn = c.pn_jid.clone().or(c.id.ends_with("@s.whatsapp.net").then(|| c.id.clone()));
                    let lid = c.lid_jid.clone().or(c.id.ends_with("@lid").then(|| c.id.clone()));
                    if let (Some(pn), Some(lid)) = (pn, lid) {
                        db.link_ids(&lid, &pn)?;
                    }
                }
                db.set_name(&c.id, &name, 2)?;
                db.add(&rows)
            });
        }
        // The names people go by come in a part of their own, without conversations.
        if h.decompressed_size() < 32 * 1024 * 1024 {
            if let Some(all) = h.get() {
                self.write(|db| {
                    for m in &all.phone_number_to_lid_mappings {
                        if let (Some(pn), Some(lid)) = (&m.pn_jid, &m.lid_jid) {
                            db.link_ids(lid, pn)?;
                        }
                    }
                    for p in &all.pushnames {
                        if let (Some(id), Some(name)) = (&p.id, &p.pushname) {
                            db.set_name(id, name, 1)?;
                        }
                    }
                    Ok(())
                });
            }
        }
        let progress = h.progress();
        self.set(|s| s.history = progress.or(s.history));
    }
}

fn tags(m: &wa::Message) -> Vec<String> {
    context(m).map(|c| c.mentioned_jid.iter().take(50).cloned().collect()).unwrap_or_default()
}

fn valid_tags(text: &str, ids: &[String], recent: &[crate::whatsapp_store::Message]) -> bool {
    ids.len() <= 5 && ids.iter().all(|id| {
        let Some((n, server)) = id.split_once('@') else { return false };
        matches!(server, "lid" | "s.whatsapp.net") && !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())
            && text.split('@').skip(1).any(|part| part.strip_prefix(n).is_some_and(|tail| !tail.starts_with(|c: char| c.is_ascii_digit())))
            && recent.iter().any(|m| m.group && (m.participant == *id || m.mentions.contains(id)))
    })
}

fn outgoing_message(text: &str, ids: &[String]) -> wa::Message {
    use crate::whatsapp_media::with;
    use whatsapp_rust::wacore::proto_helpers::MessageBuilderExt;
    if ids.is_empty() {
        return wa::Message::text(text);
    }
    with(|m: &mut wa::Message| {
        m.extended_text_message = with(|t: &mut wa::message::ExtendedTextMessage| {
            t.text = Some(text.into());
            t.context_info = with(|c: &mut wa::ContextInfo| c.mentioned_jid = ids.to_vec()).into();
        }).into();
    })
}

/// Whom a message mentions, and what it answers.
fn context(m: &wa::Message) -> Option<&wa::ContextInfo> {
    let base = m.get_base_message();
    (base.extended_text_message.as_option().and_then(|t| t.context_info.as_option()))
        .or_else(|| base.image_message.as_option().and_then(|i| i.context_info.as_option()))
        .or_else(|| base.video_message.as_option().and_then(|v| v.context_info.as_option()))
        .or_else(|| base.sticker_message.as_option().and_then(|s| s.context_info.as_option()))
        .or_else(|| base.document_message.as_option().and_then(|d| d.context_info.as_option()))
}

/// An id's user part, without the device.
fn bare(id: &str) -> &str {
    id.split(['@', ':']).next().unwrap_or(id)
}

fn past(chat: &str, w: &wa::WebMessageInfo) -> Option<NewMessage> {
    let key = w.key.as_option()?;
    let from_me = key.from_me.unwrap_or(false);
    let sender = key.participant.clone().or(w.participant.clone()).unwrap_or_else(|| if from_me { "me".into() } else { chat.to_string() });
    Some(NewMessage {
        id: key.id.clone()?,
        chat: chat.to_string(),
        sender,
        sender_name: w.push_name.clone().filter(|n| !n.is_empty()),
        from_me,
        at: i64::try_from(w.message_timestamp?).ok()?.checked_mul(1000)?,
        text: describe(w.message.as_option()?)?,
        picture: picture(w.message.as_option()?),
        mentions: tags(w.message.as_option()?),
        mentions_me: false,
        to_clanker: false,
        live: false,
    })
}

/// A message in words, or None for what isn't one (reactions, keys, settings).
fn describe(m: &wa::Message) -> Option<String> {
    if m.is_view_once() {
        return Some("[View-once message]".into());
    }
    let base = m.get_base_message();
    let caption = base.get_caption().filter(|c| !c.trim().is_empty());
    let with = |kind: String| Some(caption.map_or_else(|| format!("[{kind}]"), |c| if by_clanker(c) { format!("{c} [{kind}]") } else { format!("[{kind}] {c}") }));
    if base.image_message.is_set() {
        return with("Photo".into());
    }
    if base.video_message.is_set() {
        return with("Video".into());
    }
    if let Some(d) = base.document_message.as_option() {
        return with(format!("Document: {}", d.file_name.as_deref().unwrap_or("unnamed")));
    }
    if let Some(a) = base.audio_message.as_option() {
        return Some(if a.ptt.unwrap_or(false) { "[Voice message]".into() } else { "[Audio]".into() });
    }
    if base.sticker_message.is_set() {
        return Some("[Sticker]".into());
    }
    if base.location_message.is_set() || base.live_location_message.is_set() {
        return Some("[Location]".into());
    }
    if let Some(c) = base.contact_message.as_option() {
        return Some(format!("[Contact: {}]", c.display_name.as_deref().unwrap_or("unnamed")));
    }
    let poll = base.poll_creation_message.as_option().or(base.poll_creation_message_v3.as_option());
    if let Some(p) = poll {
        return Some(format!("[Poll: {}]", p.name.as_deref().unwrap_or("untitled")));
    }
    let text = base.text_content().filter(|t| !t.trim().is_empty())?;
    Some(match base.extended_text_message.as_option().and_then(preview) {
        Some(p) => format!("{text}\n[Link preview: {p}]"),
        None => text.to_string(),
    })
}

/// What the sender's app put under a link.
fn preview(t: &wa::message::ExtendedTextMessage) -> Option<String> {
    let said = [&t.title, &t.description].into_iter().flatten().map(|s| s.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|s| !s.is_empty());
    let line: String = said.collect::<Vec<_>>().join(". ").chars().take(400).collect();
    (!line.is_empty()).then_some(line)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::whatsapp_media::with;
    use whatsapp_rust::wacore::proto_helpers::MessageBuilderExt;

    #[test]
    fn messages_in_words() {
        assert_eq!(describe(&wa::Message::text("hi")).as_deref(), Some("hi"));
        assert_eq!(describe(&wa::Message::text("  ")), None);
        assert_eq!(describe(&wa::Message::default()), None);
        let link = with(|m: &mut wa::Message| {
            m.extended_text_message = with(|t: &mut wa::message::ExtendedTextMessage| {
                t.text = Some("https://a.com".into());
                t.title = Some("A  video".into());
                t.description = Some("By\nAnn".into());
            })
            .into();
        });
        assert_eq!(describe(&link).as_deref(), Some("https://a.com\n[Link preview: A video. By Ann]"));
    }

    #[test]
    fn answering_clankers_message_speaks_to_it() {
        let sink = Sink { status: Default::default(), store: Default::default(), linked: PathBuf::new(), me: vec!["6591@s.whatsapp.net".into()] };
        let quoting = |who: &str, text: &str| {
            with(|m: &mut wa::Message| {
                m.extended_text_message = with(|t: &mut wa::message::ExtendedTextMessage| {
                    t.text = Some("how come?".into());
                    t.context_info = with(|c: &mut wa::ContextInfo| {
                        c.participant = Some(who.into());
                        c.quoted_message = wa::Message::text(text).into();
                    })
                    .into();
                })
                .into();
            })
        };
        assert!(sink.answers_clanker(&quoting("6591:3@s.whatsapp.net", "Clanker: hi")));
        assert!(!sink.answers_clanker(&quoting("6591@s.whatsapp.net", "hi")));
        // Someone else's Clanker.
        assert!(!sink.answers_clanker(&quoting("6592@s.whatsapp.net", "Clanker: hi")));
        assert!(!sink.answers_clanker(&wa::Message::text("Clanker: hi")));
    }

    #[test]
    fn mentions_round_trip_and_stay_in_the_group() {
        let mut db = Store::open(std::path::Path::new(":memory:")).unwrap();
        db.link_ids("11111@lid", "22222@s.whatsapp.net").unwrap();
        let ids = vec!["33333@lid".to_string()];
        let wire = outgoing_message("Clanker: hi @33333", &ids);
        assert_eq!(tags(&wire), ids);
        assert_eq!(describe(&wire).as_deref(), Some("Clanker: hi @33333"));
        assert!(context(&outgoing_message("hello", &[])).is_none());
        db.add(&[NewMessage {
            id: "a".into(), chat: "group@g.us".into(), sender: "11111@lid".into(), mentions: tags(&wire), ..Default::default()
        }]).unwrap();
        let rows = db.messages("group@g.us", None, 10).unwrap();
        assert_eq!(rows[0].sender, "22222@s.whatsapp.net");
        assert!(valid_tags("hi @11111", &["11111@lid".into()], &rows));
        assert!(valid_tags("hi @33333", &ids, &rows));
        assert!(!valid_tags("hi @333333", &ids, &rows));
        assert!(!valid_tags("hi @33333", &ids, &[]));
        assert!(!valid_tags("hi @44444", &["44444@lid".into()], &rows));
    }

    #[test]
    fn ids_compare_without_device_and_server() {
        assert_eq!(bare("6591:12@s.whatsapp.net"), "6591");
        assert_eq!(bare("6591@s.whatsapp.net"), "6591");
    }
}
