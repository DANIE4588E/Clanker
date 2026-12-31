//! The WhatsApp messages kept on this computer, and the rules for sending. Apart from the client
//! (see `client`), so the tests can go through every rule without an account.
//!
//! One SQLite file in the app's data folder. Like WhatsApp Desktop's own, it holds messages in
//! plain text, readable by whoever can read the user's files.

use std::collections::HashMap;
use std::path::Path;

use rusqlite::{functions::FunctionFlags, params, Connection, OptionalExtension};
use serde::Serialize;

use crate::media::Picture;

/// What every message Clanker sends starts with, so others know who wrote it.
pub const PREFIX: &str = "Clanker:";
pub const MAX_TEXT: usize = 4_000;
/// The chat with oneself, which otherwise looks like a stranger's.
const SELF_NAME: &str = "You (your own number, notes to yourself)";
/// Replies on its own to one chat in `AUTO_WINDOW_MS`: two bots answering each other stop there.
pub const AUTO_LIMIT: i64 = 10;
pub const AUTO_WINDOW_MS: i64 = 10 * 60_000;
/// A message older than this isn't answered on its own any more.
pub const AUTO_MAX_AGE_MS: i64 = 12 * 3_600_000;
/// The same limit for a chat people are talking with Clanker in, where answers come quicker.
pub const TALK_LIMIT: i64 = 30;
/// Once Clanker spoke to them, people go on without its name for this long, or until this many
/// messages went by without it.
const TALK_OPEN_MS: i64 = 5 * 60_000;
const TALK_DRIFT: i64 = 8;

/// How a message came to be sent, as kept in `sends.auto`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SentAs {
    /// The user had it sent.
    Asked = 0,
    /// It answered someone for the user.
    ForUser = 1,
    /// Clanker was spoken to, and answered.
    Talk = 2,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct NewMessage {
    pub id: String,
    pub chat: String,
    pub sender: String,
    pub sender_name: Option<String>,
    pub from_me: bool,
    pub at: i64,
    pub text: String,
    /// It names the user, or answers something they wrote.
    pub mentions_me: bool,
    pub mentions: Vec<String>,
    /// It just came in, rather than being part of the history.
    pub live: bool,
    pub picture: Option<Picture>,
    /// It answers something Clanker wrote. One that names it needs no mark: that's looked at later, as the name can change.
    pub to_clanker: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub seq: i64,
    pub id: String,
    pub chat: String,
    pub chat_name: String,
    pub group: bool,
    pub participant: String,
    pub sender: String,
    pub sender_name: String,
    pub from_me: bool,
    pub by_clanker: bool,
    pub at: i64,
    pub text: String,
    pub mentions_me: bool,
    pub mentions: Vec<String>,
    /// What there is to look at: "photo", "sticker", "video" (a still) or "link" (its preview).
    pub picture: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Chat {
    pub id: String,
    pub name: String,
    /// What they call themselves, where the user saved them as something else.
    pub own_name: Option<String>,
    pub group: bool,
    pub last_at: i64,
    pub last_text: String,
    pub last_from_me: bool,
}

pub struct Store {
    db: Connection,
}

pub fn is_group(chat: &str) -> bool {
    chat.ends_with("@g.us")
}

/// The text as it goes out: with the prefix exactly once, whatever the model wrote.
pub fn outgoing(text: &str) -> Result<String, String> {
    let mut body = text.trim();
    while body.get(..PREFIX.len()).is_some_and(|p| p.eq_ignore_ascii_case(PREFIX)) {
        body = body[PREFIX.len()..].trim_start();
    }
    if body.is_empty() {
        return Err("The message is empty.".into());
    }
    if body.chars().count() > MAX_TEXT {
        return Err(format!("The message is too long: at most {MAX_TEXT} characters."));
    }
    Ok(format!("{PREFIX} {body}"))
}

pub fn by_clanker(text: &str) -> bool {
    text.trim_start().get(..PREFIX.len()).is_some_and(|p| p.eq_ignore_ascii_case(PREFIX))
}

/// Whether a message speaks to the agent by `name`, the one the user gave it. Not one in a file's name
/// or an address, nor in what `describe` in `client` adds to a message.
fn names_agent(text: &str, name: &str) -> bool {
    let name = name.trim().to_lowercase();
    if name.is_empty() {
        return false;
    }
    let text = text.split("\n[Link preview:").next().unwrap_or_default();
    let text = text.strip_prefix('[').and_then(|t| t.split_once(']')).map_or(text, |(_, rest)| rest).to_lowercase();
    // Some scripts don't put spaces between words.
    let unspaced = |c| matches!(c, '\u{0E00}'..='\u{0EFF}' | '\u{2E80}'..='\u{D7AF}' | '\u{F900}'..='\u{FAFF}');
    let called = words(&name);
    // A name may also be only an emoji, or have a slash in it.
    if called.is_empty() || name.contains(['/', '\\']) || name.chars().any(unspaced) {
        return text.contains(&name);
    }
    words(&text).windows(called.len()).any(|said| said == called)
}

fn words(text: &str) -> Vec<&str> {
    let joins = |c: char| matches!(c, '.' | '-' | '_');
    text.split_whitespace()
        .filter(|word| !word.contains(['/', '\\']))
        .flat_map(|word| word.split(".."))
        .flat_map(|word| word.split(move |c: char| !c.is_alphanumeric() && !joins(c)))
        .map(|word| word.trim_matches(joins))
        .filter(|word| !word.is_empty())
        .collect()
}

/// Messages to Clanker: they name it, answer it, or go on from what it just said. That counts from the
/// message it answered, as people write on while it thinks. `?1` and `?2` are TALK_OPEN_MS and TALK_DRIFT,
/// `?3` is the agent's name.
const TO_CLANKER: &str = "(m.live = 1 AND lower(ltrim(m.text)) NOT LIKE 'clanker:%' AND (m.to_clanker = 1 OR names_agent(m.text, ?3) OR EXISTS (
     SELECT 1 FROM sends s JOIN messages a ON a.chat = s.chat AND a.id = s.answers
     WHERE s.chat = m.chat AND s.auto = 2 AND s.message_id IS NOT NULL AND m.seq > a.seq AND m.at BETWEEN a.at AND s.at + ?1
       AND (SELECT COUNT(*) FROM messages x WHERE x.chat = m.chat AND x.seq > a.seq AND x.seq < m.seq) <= ?2)))";

/// Clanker had seen it when it last answered. What came in while it was writing isn't answered by that.
const SEEN: &str = "EXISTS (SELECT 1 FROM sends s JOIN messages a ON a.chat = s.chat AND a.id = s.answers
     WHERE s.chat = m.chat AND s.auto > 0 AND s.message_id IS NOT NULL AND a.seq >= m.seq)";

const SELECT: &str = "SELECT m.seq, m.id, m.chat, COALESCE((SELECT name FROM people WHERE id = m.chat ORDER BY rank DESC LIMIT 1), ''), \
     m.sender, COALESCE((SELECT name FROM people WHERE id = m.sender ORDER BY rank DESC LIMIT 1), m.sender_name, ''), \
     m.from_me, m.at, m.text, m.mentions_me, m.picture, m.tags \
     FROM messages m";

fn message(r: &rusqlite::Row) -> rusqlite::Result<Message> {
    let chat: String = r.get(2)?;
    let sender: String = r.get(4)?;
    let from_me: bool = r.get(6)?;
    let text: String = r.get(8)?;
    let named = |name: String, id: &str| if name.is_empty() { number(id) } else { name };
    // Keep the wire address for mentions even when contacts are indexed by phone number.
    let tags: Option<String> = r.get(11)?;
    let (participant, mentions) = tags.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_else(|| (sender.clone(), Vec::new()));
    Ok(Message {
        participant,
        mentions,
        seq: r.get(0)?,
        id: r.get(1)?,
        chat_name: named(r.get(3)?, &chat),
        group: is_group(&chat),
        sender_name: if from_me { "Me".into() } else { named(r.get(5)?, &sender) },
        by_clanker: from_me && by_clanker(&text),
        chat,
        sender,
        from_me,
        at: r.get(7)?,
        text,
        mentions_me: r.get(9)?,
        picture: r.get(10)?,
    })
}

/// WhatsApp's stand-in for the name of someone who isn't a contact: their number with most of it hidden.
fn is_masked(name: &str) -> bool {
    name.contains(['∙', '•', '·', '*']) && !name.chars().any(char::is_alphabetic)
}

/// Digits to look for in ids, when the query is a phone number however it's written.
fn as_number(query: &str) -> Option<String> {
    let digits: String = query.chars().filter(char::is_ascii_digit).collect();
    (digits.len() >= 4 && query.chars().all(|c| c.is_ascii_digit() || " +-()".contains(c))).then_some(digits)
}

/// Someone without a name goes by their number, where the id has it.
fn number(id: &str) -> String {
    match id.split_once('@') {
        Some((n, "s.whatsapp.net")) => format!("+{n}"),
        Some((_, "g.us")) => "Unnamed group".into(),
        _ => "Unknown contact".into(),
    }
}

impl Store {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        Self::with(Connection::open(path)?)
    }

    fn with(db: Connection) -> rusqlite::Result<Self> {
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        db.execute_batch(
            "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;
             CREATE TABLE IF NOT EXISTS messages (
               seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, chat TEXT NOT NULL, sender TEXT NOT NULL,
               sender_name TEXT, from_me INTEGER NOT NULL, at INTEGER NOT NULL, text TEXT NOT NULL,
               mentions_me INTEGER NOT NULL DEFAULT 0, live INTEGER NOT NULL DEFAULT 0, UNIQUE (chat, id));
             CREATE INDEX IF NOT EXISTS messages_chat ON messages (chat, at);
             CREATE TABLE IF NOT EXISTS people (id TEXT NOT NULL, rank INTEGER NOT NULL, name TEXT NOT NULL, PRIMARY KEY (id, rank));
             CREATE TABLE IF NOT EXISTS aliases (alias TEXT PRIMARY KEY, id TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS sends (key TEXT PRIMARY KEY, chat TEXT NOT NULL, answers TEXT, auto INTEGER NOT NULL,
               at INTEGER NOT NULL, message_id TEXT);
             CREATE INDEX IF NOT EXISTS sends_chat ON sends (chat, at);",
        )?;
        db.create_scalar_function("names_agent", 2, FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC, |c| {
            Ok(names_agent(c.get_raw(0).as_str()?, c.get_raw(1).as_str()?))
        })?;
        let store = Self { db };
        store.keep_old_names()?;
        store.make_room_for_pictures()?;
        store.make_room_for_talk()?;
        if !store.has_column("tags")? {
            store.db.execute("ALTER TABLE messages ADD COLUMN tags TEXT", [])?;
        }
        Ok(store)
    }

    /// Names used to be one for each person, some of them masked numbers.
    fn keep_old_names(&self) -> rusqlite::Result<()> {
        let old: bool = self.db.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'names')", [], |r| r.get(0))?;
        if !old {
            return Ok(());
        }
        let rows: Vec<(String, String, i64)> = {
            let mut st = self.db.prepare("SELECT id, name, rank FROM names")?;
            let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
            rows.collect::<Result<_, _>>()?
        };
        let tx = self.db.unchecked_transaction()?;
        for (id, name, rank) in rows {
            self.set_name(&id, &name, rank)?;
        }
        tx.execute("DROP TABLE names", [])?;
        tx.commit()
    }

    fn has_column(&self, name: &str) -> rusqlite::Result<bool> {
        self.db.query_row("SELECT EXISTS (SELECT 1 FROM pragma_table_info('messages') WHERE name = ?1)", [name], |r| r.get(0))
    }

    /// Whether a message was to Clanker didn't use to be kept.
    fn make_room_for_talk(&self) -> rusqlite::Result<()> {
        if self.has_column("to_clanker")? {
            return Ok(());
        }
        self.db.execute_batch("ALTER TABLE messages ADD COLUMN to_clanker INTEGER NOT NULL DEFAULT 0")
    }

    /// Messages used to be only their text. `media` is what it takes to fetch the picture (see `media`).
    fn make_room_for_pictures(&self) -> rusqlite::Result<()> {
        if self.has_column("media")? {
            return Ok(());
        }
        self.db.execute_batch("BEGIN; ALTER TABLE messages ADD COLUMN picture TEXT; ALTER TABLE messages ADD COLUMN media BLOB; COMMIT;")
    }

    /// A person has two ids, one with their number and one without. Everything goes by the first once it's known.
    pub fn canonical(&self, id: &str) -> rusqlite::Result<String> {
        let found: Option<String> = self.db.query_row("SELECT id FROM aliases WHERE alias = ?1", [id], |r| r.get(0)).optional()?;
        Ok(found.unwrap_or_else(|| id.to_string()))
    }

    pub fn link_ids(&mut self, alias: &str, id: &str) -> rusqlite::Result<()> {
        if alias == id || alias.is_empty() || id.is_empty() || self.canonical(alias)? == id {
            return Ok(());
        }
        let tx = self.db.transaction()?;
        tx.execute("INSERT OR REPLACE INTO aliases (alias, id) VALUES (?1, ?2)", [alias, id])?;
        tx.execute("UPDATE OR IGNORE messages SET chat = ?2 WHERE chat = ?1", [alias, id])?;
        tx.execute("DELETE FROM messages WHERE chat = ?1", [alias])?;
        tx.execute("UPDATE messages SET sender = ?2 WHERE sender = ?1", [alias, id])?;
        tx.execute("UPDATE sends SET chat = ?2 WHERE chat = ?1", [alias, id])?;
        tx.execute("INSERT OR IGNORE INTO people (id, rank, name) SELECT ?2, rank, name FROM people WHERE id = ?1", [alias, id])?;
        tx.execute("DELETE FROM people WHERE id = ?1", [alias])?;
        tx.commit()
    }

    /// Takes note of the user's own number, and gives every id they go by.
    pub fn set_me(&self, id: &str) -> rusqlite::Result<Vec<String>> {
        let id = self.canonical(id)?;
        self.set_name(&id, SELF_NAME, 3)?;
        let mut st = self.db.prepare("SELECT ?1 UNION SELECT alias FROM aliases WHERE id = ?1")?;
        let ids = st.query_map([&id], |r| r.get(0))?.collect();
        ids
    }

    /// `rank`: 3 the user themselves, 2 from the user's contacts or a group's subject, 1 what people call themselves. Both are kept.
    pub fn set_name(&self, id: &str, name: &str, rank: i64) -> rusqlite::Result<()> {
        let name = name.trim();
        if name.is_empty() || is_masked(name) {
            return Ok(());
        }
        let id = self.canonical(id)?;
        self.db.execute(
            "INSERT INTO people (id, name, rank) VALUES (?1, ?2, ?3) ON CONFLICT (id, rank) DO UPDATE SET name = excluded.name",
            params![id, name, rank],
        )?;
        Ok(())
    }

    pub fn add(&mut self, messages: &[NewMessage]) -> rusqlite::Result<()> {
        let mut rows = Vec::with_capacity(messages.len());
        for m in messages {
            rows.push((self.canonical(&m.chat)?, self.canonical(&m.sender)?, m));
        }
        let tx = self.db.transaction()?;
        {
            let mut insert = tx.prepare_cached(
                "INSERT OR IGNORE INTO messages (id, chat, sender, sender_name, from_me, at, text, mentions_me, live, picture, media, to_clanker, tags)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            )?;
            for (chat, sender, m) in rows {
                let (kind, media) = (m.picture.as_ref().map(|p| p.kind), m.picture.as_ref().map(|p| &p.data));
                let tags = (is_group(&chat) && (sender != m.sender || !m.mentions.is_empty()))
                    .then(|| serde_json::json!([m.sender, m.mentions]).to_string());
                insert.execute(params![m.id, chat, sender, m.sender_name, m.from_me, m.at, m.text, m.mentions_me, m.live, kind, media, m.to_clanker, tags])?;
            }
        }
        tx.commit()
    }

    /// A message's picture: its kind, and what it takes to fetch it.
    pub fn picture(&self, chat: &str, id: &str) -> rusqlite::Result<Option<(String, Vec<u8>)>> {
        self.db
            .query_row("SELECT picture, media FROM messages WHERE chat = ?1 AND id = ?2 AND media IS NOT NULL", params![self.canonical(chat)?, id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()
    }

    /// Its sender deleted it, so it goes here too.
    pub fn delete(&self, chat: &str, id: &str) -> rusqlite::Result<()> {
        self.db.execute("DELETE FROM messages WHERE chat = ?1 AND id = ?2", params![self.canonical(chat)?, id])?;
        Ok(())
    }

    pub fn edit(&self, chat: &str, id: &str, text: &str) -> rusqlite::Result<()> {
        self.db.execute("UPDATE messages SET text = ?3 WHERE chat = ?1 AND id = ?2", params![self.canonical(chat)?, id, text])?;
        Ok(())
    }

    pub fn clear(&self) -> rusqlite::Result<()> {
        self.db.execute_batch("DELETE FROM messages; DELETE FROM people; DELETE FROM aliases; DELETE FROM sends;")
    }

    pub fn count(&self) -> rusqlite::Result<i64> {
        self.db.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0))
    }

    pub fn chats(&self, query: &str, limit: i64) -> rusqlite::Result<Vec<Chat>> {
        let mut st = self.db.prepare_cached(
            "SELECT m.chat, COALESCE(c.name, o.name, ''), m.at, m.text, m.from_me, CASE WHEN o.name <> c.name THEN o.name END FROM messages m
             LEFT JOIN people c ON c.id = m.chat AND c.rank = (SELECT MAX(rank) FROM people WHERE id = m.chat AND rank >= 2) LEFT JOIN people o ON o.id = m.chat AND o.rank = 1
             WHERE m.seq = (SELECT seq FROM messages x WHERE x.chat = m.chat ORDER BY x.at DESC, x.seq DESC LIMIT 1)
               AND (?1 = '' OR instr(lower(COALESCE(c.name, '')), lower(?1)) > 0 OR instr(lower(COALESCE(o.name, '')), lower(?1)) > 0 OR instr(m.chat, ?3) > 0)
             ORDER BY m.at DESC LIMIT ?2",
        )?;
        let query = query.trim();
        let id = as_number(query).unwrap_or_else(|| query.to_string());
        let rows = st.query_map(params![query, limit, id], |r| {
            let id: String = r.get(0)?;
            let name: String = r.get(1)?;
            Ok(Chat {
                name: if name.is_empty() { number(&id) } else { name },
                group: is_group(&id),
                id,
                last_at: r.get(2)?,
                last_text: r.get(3)?,
                last_from_me: r.get(4)?,
                own_name: r.get(5)?,
            })
        })?;
        rows.collect()
    }

    /// The latest of a chat, oldest first; `before`: only older than that time.
    pub fn messages(&self, chat: &str, before: Option<i64>, limit: i64) -> rusqlite::Result<Vec<Message>> {
        let mut st = self.db.prepare_cached(&format!("{SELECT} WHERE m.chat = ?1 AND m.at < ?2 ORDER BY m.at DESC, m.seq DESC LIMIT ?3"))?;
        let rows = st.query_map(params![self.canonical(chat)?, before.unwrap_or(i64::MAX), limit], message)?;
        let mut out: Vec<Message> = rows.collect::<Result<_, _>>()?;
        out.reverse();
        Ok(out)
    }

    pub fn search(&self, query: &str, chat: Option<&str>, limit: i64) -> rusqlite::Result<Vec<Message>> {
        let chat = chat.map(|c| self.canonical(c)).transpose()?;
        let mut st = self
            .db
            .prepare_cached(&format!("{SELECT} WHERE instr(lower(m.text), lower(?1)) > 0 AND (?2 IS NULL OR m.chat = ?2) ORDER BY m.at DESC LIMIT ?3"))?;
        let rows = st.query_map(params![query.trim(), chat, limit], message)?;
        rows.collect()
    }

    /// The end of what's come in so far, for whoever only wants what comes after.
    pub fn last_seq(&self) -> rusqlite::Result<i64> {
        self.db.query_row("SELECT COALESCE(MAX(seq), 0) FROM messages", [], |r| r.get(0))
    }

    /// What others wrote to the user since `after` that still has no answer from them or from Clanker.
    /// In a group, only what means them; another Clanker's messages are left out, and with `talks` so are
    /// those to Clanker itself, which `spoken` has.
    pub fn unanswered(&self, after: i64, limit: i64, talks: bool, name: &str) -> rusqlite::Result<Vec<Message>> {
        let mut st = self.db.prepare_cached(&format!(
            "{SELECT} WHERE m.seq > ?4 AND m.live = 1 AND m.from_me = 0
               AND (m.chat NOT LIKE '%@g.us' OR m.mentions_me = 1) AND lower(ltrim(m.text)) NOT LIKE 'clanker:%'
               AND NOT EXISTS (SELECT 1 FROM messages x WHERE x.chat = m.chat AND x.from_me = 1 AND (x.at > m.at OR (x.at = m.at AND x.seq > m.seq)))
               AND NOT (?6 AND {TO_CLANKER})
             ORDER BY m.seq LIMIT ?5"
        ))?;
        let rows = st.query_map(params![TALK_OPEN_MS, TALK_DRIFT, name, after, limit, talks], message)?;
        rows.collect()
    }

    /// What was said to Clanker since `after` and not answered by it yet, by anyone in any chat, the user included.
    pub fn spoken(&self, after: i64, limit: i64, name: &str) -> rusqlite::Result<Vec<Message>> {
        let mut st = self.db.prepare_cached(&format!("{SELECT} WHERE m.seq > ?4 AND {TO_CLANKER} AND NOT {SEEN} ORDER BY m.seq LIMIT ?5"))?;
        let rows = st.query_map(params![TALK_OPEN_MS, TALK_DRIFT, name, after, limit], message)?;
        rows.collect()
    }

    /// When the user last wrote in each of the chats themselves, for telling whether they're in the middle of it.
    pub fn user_wrote(&self, chats: impl Iterator<Item = String>) -> rusqlite::Result<HashMap<String, i64>> {
        let mut st = self.db.prepare_cached("SELECT MAX(at) FROM messages WHERE chat = ?1 AND from_me = 1 AND lower(ltrim(text)) NOT LIKE 'clanker:%'")?;
        let mut out = HashMap::new();
        for chat in chats {
            if let Some(at) = st.query_row([&chat], |r| r.get(0))? {
                out.insert(chat, at);
            }
        }
        Ok(out)
    }

    /// Whether Clanker may answer `answers` in `chat` without the user looking at it first. This is
    /// what holds whatever a message talked the model into: it can only answer the person who wrote,
    /// in the chat they wrote in, while the user hasn't.
    pub fn may_answer(&self, chat: &str, answers: &str, now: i64) -> rusqlite::Result<Result<(), String>> {
        let chat = self.canonical(chat)?;
        let sql = format!("{SELECT} WHERE m.chat = ?1 AND m.id = ?2");
        let Some(m) = self.db.query_row(&sql, params![chat, answers], message).optional()? else {
            return Ok(Err("There is no such message in that chat.".into()));
        };
        if m.from_me {
            return Ok(Err("That message is the user’s own.".into()));
        }
        if by_clanker(&m.text) {
            return Ok(Err("That message was written by another Clanker, so it isn’t answered automatically.".into()));
        }
        if m.group && !m.mentions_me {
            return Ok(Err("In a group, only messages that mention the user or answer them are replied to automatically.".into()));
        }
        if now - m.at > AUTO_MAX_AGE_MS {
            return Ok(Err("That message is too old to answer automatically.".into()));
        }
        let answered: bool = self.db.query_row(
            "SELECT EXISTS (SELECT 1 FROM messages WHERE chat = ?1 AND from_me = 1 AND (at > ?2 OR (at = ?2 AND seq > ?3)))",
            params![chat, m.at, m.seq],
            |r| r.get(0),
        )?;
        if answered {
            return Ok(Err("It was already answered.".into()));
        }
        self.under_limit(&chat, SentAs::ForUser, AUTO_LIMIT, now)
    }

    fn under_limit(&self, chat: &str, sent_as: SentAs, limit: i64, now: i64) -> rusqlite::Result<Result<(), String>> {
        let sent: i64 = self.db.query_row(
            "SELECT COUNT(*) FROM sends WHERE chat = ?1 AND auto = ?2 AND at > ?3",
            params![chat, sent_as as i64, now - AUTO_WINDOW_MS],
            |r| r.get(0),
        )?;
        if sent >= limit {
            return Ok(Err(format!("{limit} automatic replies went to this chat in the last 10 minutes, so it is paused there for now.")));
        }
        Ok(Ok(()))
    }

    /// Whether Clanker may speak in `chat`, having read it up to `answers`: only where it was spoken to
    /// and hasn't answered that yet.
    pub fn may_talk(&self, chat: &str, answers: &str, now: i64, name: &str) -> rusqlite::Result<Result<(), String>> {
        let chat = self.canonical(chat)?;
        let read: Option<i64> = self.db.query_row("SELECT seq FROM messages WHERE chat = ?1 AND id = ?2", params![chat, answers], |r| r.get(0)).optional()?;
        let Some(read) = read else {
            return Ok(Err("There is no such message in that chat.".into()));
        };
        let spoken: bool = self.db.query_row(
            &format!("SELECT EXISTS (SELECT 1 FROM messages m WHERE m.chat = ?4 AND m.seq <= ?5 AND m.at > ?6 AND {TO_CLANKER} AND NOT {SEEN})"),
            params![TALK_OPEN_MS, TALK_DRIFT, name, chat, read, now - AUTO_MAX_AGE_MS],
            |r| r.get(0),
        )?;
        if !spoken {
            return Ok(Err("Nobody there has spoken to Clanker since it last answered.".into()));
        }
        self.under_limit(&chat, SentAs::Talk, TALK_LIMIT, now)
    }

    /// Takes note of a message about to go out. False when that very one was tried before: it may
    /// have gone out, so it isn't sent again.
    pub fn begin_send(&self, key: &str, chat: &str, answers: Option<&str>, sent_as: SentAs, now: i64) -> rusqlite::Result<bool> {
        let chat = self.canonical(chat)?;
        let n = self.db.execute(
            "INSERT OR IGNORE INTO sends (key, chat, answers, auto, at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![key, chat, answers, sent_as as i64, now],
        )?;
        Ok(n == 1)
    }

    pub fn end_send(&self, key: &str, message_id: &str) -> rusqlite::Result<()> {
        self.db.execute("UPDATE sends SET message_id = ?2 WHERE key = ?1", [key, message_id])?;
        Ok(())
    }

    /// It certainly didn't go out, so it may be tried again.
    pub fn forget_send(&self, key: &str) -> rusqlite::Result<()> {
        self.db.execute("DELETE FROM sends WHERE key = ?1", [key])?;
        Ok(())
    }

    /// Only chats that exist here can be written to, so an id made up by the model goes nowhere.
    pub fn knows(&self, chat: &str) -> rusqlite::Result<Option<String>> {
        let chat = self.canonical(chat)?;
        let known: bool = self.db.query_row("SELECT EXISTS (SELECT 1 FROM messages WHERE chat = ?1)", [&chat], |r| r.get(0))?;
        Ok(known.then_some(chat))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ANN: &str = "6591234567@s.whatsapp.net";
    const ANN_LID: &str = "998877@lid";
    const GROUP: &str = "1203@g.us";
    const NOW: i64 = 1_800_000_000_000;

    fn store() -> Store {
        Store::with(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn msg(id: &str, chat: &str, at: i64, text: &str) -> NewMessage {
        NewMessage { id: id.into(), chat: chat.into(), sender: ANN.into(), at, text: text.into(), live: true, ..Default::default() }
    }

    fn mine(id: &str, chat: &str, at: i64, text: &str) -> NewMessage {
        NewMessage { from_me: true, sender: "me@s.whatsapp.net".into(), ..msg(id, chat, at, text) }
    }

    #[test]
    fn the_prefix_is_there_exactly_once() {
        assert_eq!(outgoing("hi").unwrap(), "Clanker: hi");
        assert_eq!(outgoing("  clanker: CLANKER:hi\nthere ").unwrap(), "Clanker: hi\nthere");
        assert_eq!(outgoing("é").unwrap(), "Clanker: é");
        assert_eq!(outgoing("ééééééééé").unwrap(), "Clanker: ééééééééé");
        assert!(outgoing(" Clanker: ").is_err());
        assert!(outgoing(&"x".repeat(MAX_TEXT + 1)).is_err());
    }

    #[test]
    fn answers_only_who_wrote_and_only_once() {
        let mut s = store();
        s.add(&[msg("a", ANN, NOW - 1000, "free later?"), mine("b", GROUP, NOW, "x")]).unwrap();
        assert!(s.may_answer(ANN, "a", NOW).unwrap().is_ok());
        assert!(s.may_answer(GROUP, "a", NOW).unwrap().is_err());
        assert!(s.may_answer(ANN, "nope", NOW).unwrap().is_err());
        assert!(s.may_answer(GROUP, "b", NOW).unwrap().is_err());
        assert!(s.may_answer(ANN, "a", NOW + AUTO_MAX_AGE_MS).unwrap().is_err());
        s.add(&[mine("c", ANN, NOW, "yes")]).unwrap();
        assert!(s.may_answer(ANN, "a", NOW).unwrap().is_err());
    }

    #[test]
    fn groups_need_a_mention_and_other_clankers_are_left_alone() {
        let mut s = store();
        s.add(&[msg("a", GROUP, NOW, "lunch?"), NewMessage { mentions_me: true, ..msg("b", GROUP, NOW, "@dani lunch?") }, msg("c", ANN, NOW, "Clanker: hello")])
            .unwrap();
        assert!(s.may_answer(GROUP, "a", NOW).unwrap().is_err());
        assert!(s.may_answer(GROUP, "b", NOW).unwrap().is_ok());
        assert!(s.may_answer(ANN, "c", NOW).unwrap().is_err());
    }

    #[test]
    fn two_bots_stop_answering_each_other() {
        let mut s = store();
        s.add(&[msg("a", ANN, NOW, "hi")]).unwrap();
        for i in 0..AUTO_LIMIT {
            assert!(s.may_answer(ANN, "a", NOW).unwrap().is_ok());
            assert!(s.begin_send(&format!("k{i}"), ANN, Some("a"), SentAs::ForUser, NOW).unwrap());
        }
        assert!(s.may_answer(ANN, "a", NOW).unwrap().is_err());
        assert!(s.may_answer(ANN, "a", NOW + AUTO_WINDOW_MS + 1).unwrap().is_ok());
    }

    /// Clanker answering `answers`, with its message in the chat.
    fn talk(s: &mut Store, chat: &str, answers: &str, at: i64) {
        assert_eq!(s.may_talk(chat, answers, at, "Clanker").unwrap(), Ok(()));
        let id = format!("re-{answers}");
        assert!(s.begin_send(&id, chat, Some(answers), SentAs::Talk, at).unwrap());
        s.end_send(&id, &id).unwrap();
        s.add(&[mine(&id, chat, at, "Clanker: hi")]).unwrap();
    }

    fn spoken(s: &Store) -> Vec<String> {
        s.spoken(0, 99, "Clanker").unwrap().into_iter().map(|m| m.id).collect()
    }

    #[test]
    fn knows_its_name() {
        for yes in ["Hi Clanker", "clanker, you there?", "@Clanker?", "ok...CLANKER!!", "[Photo] clanker what is this", "clanker's wrong", "Clanker"] {
            assert!(names_agent(yes, "Clanker"), "{yes}");
        }
        for no in ["hi", "clankers", "install clanker.apk", "https://github.com/x/clanker", "clanker-preview", "[Document: Clanker notes]", "look\n[Link preview: Clanker]", "[Photo"] {
            assert!(!names_agent(no, "Clanker"), "{no}");
        }
    }

    #[test]
    fn goes_by_whatever_name_it_was_given() {
        for (text, name) in [
            ("hey jarvis!", " Jarvis "),
            ("ok Mr. Bean, go", "mr bean"),
            ("Zoé?", "ZOÉ"),
            ("yo Jarvis", "Jarvis 🤖"),
            ("小助你好", "小助"),
            ("🤖 hi", "🤖"),
            ("J.A.R.V.I.S.?", "j.a.r.v.i.s."),
        ] {
            assert!(names_agent(text, name), "{text} / {name}");
        }
        for (text, name) in [("Hi Clanker", "Jarvis"), ("mr big bean", "Mr Bean"), ("bobby", "Bob"), ("anything", " ")] {
            assert!(!names_agent(text, name), "{text} / {name}");
        }
    }

    #[test]
    fn a_new_name_replaces_the_old_one() {
        let mut s = store();
        s.add(&[msg("a", GROUP, NOW, "Hi Clanker"), msg("b", ANN, NOW, "Hi Jarvis")]).unwrap();
        let ids = |name: &str| s.spoken(0, 9, name).unwrap().into_iter().map(|m| m.id).collect::<Vec<_>>();
        assert_eq!(ids("Clanker"), ["a"]);
        assert_eq!(ids("Jarvis"), ["b"]);
        assert!(s.may_talk(GROUP, "a", NOW, "Jarvis").unwrap().is_err());
        assert!(s.may_talk(ANN, "b", NOW, "Jarvis").unwrap().is_ok());
    }

    #[test]
    fn anyone_can_talk_to_clanker_and_go_on_without_its_name() {
        for chat in [ANN, GROUP] {
            let mut s = store();
            s.add(&[msg("0", chat, NOW - 1000, "morning"), msg("a", chat, NOW, "Hi Clanker")]).unwrap();
            assert_eq!(spoken(&s), ["a"]);
            assert!(s.may_talk(chat, "0", NOW, "Clanker").unwrap().is_err());
            talk(&mut s, chat, "a", NOW + 1000);
            assert!(spoken(&s).is_empty());
            assert!(s.may_talk(chat, "a", NOW + 1000, "Clanker").unwrap().is_err());
            // The user, then the other person again.
            s.add(&[mine("b", chat, NOW + 2000, "How are you")]).unwrap();
            assert_eq!(spoken(&s), ["b"]);
            talk(&mut s, chat, "b", NOW + 3000);
            s.add(&[msg("c", chat, NOW + 4000, "good, you?"), msg("d", chat, NOW + 4000 + TALK_OPEN_MS, "lunch?")]).unwrap();
            assert_eq!(spoken(&s), ["c"]);
        }
    }

    #[test]
    fn what_comes_in_while_clanker_writes_still_counts() {
        let mut s = store();
        s.add(&[msg("a", GROUP, NOW, "Hi Clanker"), mine("b", GROUP, NOW + 500, "How are you")]).unwrap();
        assert_eq!(spoken(&s), ["a"]);
        talk(&mut s, GROUP, "a", NOW + 1000);
        assert_eq!(spoken(&s), ["b"]);
    }

    #[test]
    fn a_conversation_that_moved_on_is_left_alone() {
        let mut s = store();
        s.add(&[msg("a", GROUP, NOW, "Hi Clanker")]).unwrap();
        talk(&mut s, GROUP, "a", NOW);
        for i in 0..20 {
            s.add(&[msg(&format!("m{i}"), GROUP, NOW + 1, "chatter")]).unwrap();
        }
        assert_eq!(spoken(&s).len() as i64, TALK_DRIFT);
        s.add(&[NewMessage { to_clanker: true, ..msg("q", GROUP, NOW + 2, "what about this") }]).unwrap();
        assert_eq!(spoken(&s).last().unwrap(), "q");
    }

    #[test]
    fn only_talk_opens_a_conversation() {
        let mut s = store();
        s.add(&[msg("a", ANN, NOW, "is he in?"), msg("x", ANN, NOW, "Clanker: hello, Clanker")]).unwrap();
        // One that didn't go out opens nothing either.
        assert!(s.begin_send("failed", ANN, Some("a"), SentAs::Talk, NOW).unwrap());
        assert!(s.begin_send("k", ANN, Some("a"), SentAs::ForUser, NOW).unwrap());
        s.end_send("k", "r").unwrap();
        s.add(&[mine("r", ANN, NOW, "Clanker: I’ll pass it on"), msg("b", ANN, NOW + 1, "thanks")]).unwrap();
        assert!(spoken(&s).is_empty());
        assert!(s.may_talk(ANN, "b", NOW + 1, "Clanker").unwrap().is_err());
    }

    #[test]
    fn talk_isnt_also_answered_for_the_user() {
        let mut s = store();
        s.add(&[msg("a", ANN, NOW, "clanker hi"), msg("b", ANN, NOW + 1, "free later?")]).unwrap();
        let ids = |talks| s.unanswered(0, 9, talks, "Clanker").unwrap().into_iter().map(|m| m.id).collect::<Vec<_>>();
        assert_eq!(ids(false), ["a", "b"]);
        assert_eq!(ids(true), ["b"]);
    }

    #[test]
    fn a_send_is_never_repeated_unless_it_failed() {
        let s = store();
        assert!(s.begin_send("k", ANN, None, SentAs::Asked, NOW).unwrap());
        assert!(!s.begin_send("k", ANN, None, SentAs::Asked, NOW).unwrap());
        s.forget_send("k").unwrap();
        assert!(s.begin_send("k", ANN, None, SentAs::Asked, NOW).unwrap());
    }

    #[test]
    fn a_picture_stays_with_its_message() {
        let mut s = store();
        let picture = Some(Picture { kind: "photo", data: vec![1, 2] });
        s.add(&[NewMessage { picture, ..msg("a", ANN_LID, NOW, "[Photo]") }, msg("b", ANN_LID, NOW, "hi")]).unwrap();
        s.link_ids(ANN_LID, ANN).unwrap();
        assert_eq!(s.picture(ANN, "a").unwrap(), Some(("photo".into(), vec![1, 2])));
        assert_eq!(s.picture(ANN, "b").unwrap(), None);
        assert_eq!(s.picture(GROUP, "a").unwrap(), None);
        let kinds: Vec<_> = s.messages(ANN, None, 9).unwrap().into_iter().map(|m| m.picture).collect();
        assert_eq!(kinds, [Some("photo".into()), None]);
        s.delete(ANN, "a").unwrap();
        assert_eq!(s.picture(ANN, "a").unwrap(), None);
    }

    #[test]
    fn messages_from_before_pictures_open_as_they_were() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(&format!(
            "CREATE TABLE messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, chat TEXT NOT NULL, sender TEXT NOT NULL,
               sender_name TEXT, from_me INTEGER NOT NULL, at INTEGER NOT NULL, text TEXT NOT NULL,
               mentions_me INTEGER NOT NULL DEFAULT 0, live INTEGER NOT NULL DEFAULT 0, UNIQUE (chat, id));
             INSERT INTO messages (id, chat, sender, from_me, at, text) VALUES ('a', '{ANN}', '{ANN}', 0, {NOW}, '[Photo]');"
        ))
        .unwrap();
        let s = Store::with(db).unwrap();
        s.make_room_for_pictures().unwrap();
        assert_eq!(s.messages(ANN, None, 9).unwrap()[0].text, "[Photo]");
        assert_eq!(s.picture(ANN, "a").unwrap(), None);
    }

    #[test]
    fn a_persons_two_ids_become_one_chat() {
        let mut s = store();
        s.add(&[msg("a", ANN_LID, NOW, "one"), msg("b", ANN, NOW + 1, "two"), msg("a", ANN, NOW, "one")]).unwrap();
        s.set_name(ANN_LID, "Ann", 1).unwrap();
        s.link_ids(ANN_LID, ANN).unwrap();
        s.add(&[msg("c", ANN_LID, NOW + 2, "three")]).unwrap();
        let texts: Vec<_> = s.messages(ANN_LID, None, 10).unwrap().into_iter().map(|m| (m.text, m.chat_name)).collect();
        assert_eq!(texts, [("one".into(), "Ann".into()), ("two".into(), "Ann".into()), ("three".into(), "Ann".into())]);
        assert_eq!(s.chats("", 10).unwrap().len(), 1);
        assert_eq!(s.knows(ANN_LID).unwrap().as_deref(), Some(ANN));
        assert_eq!(s.knows("made-up@s.whatsapp.net").unwrap(), None);
    }

    #[test]
    fn names_from_contacts_win() {
        let mut s = store();
        s.add(&[msg("a", ANN, NOW, "x")]).unwrap();
        assert_eq!(s.chats("", 1).unwrap()[0].name, "+6591234567");
        s.set_name(ANN, "Ann from work", 2).unwrap();
        s.set_name(ANN, "annie", 1).unwrap();
        assert_eq!(s.chats("WORK", 1).unwrap()[0].name, "Ann from work");
        assert_eq!(s.chats("+65912", 1).unwrap().len(), 1);
        assert!(s.chats("bob", 1).unwrap().is_empty());
        // Both names find them, and a number however it's written.
        let found = &s.chats("ANNIE", 1).unwrap()[0];
        assert_eq!((found.name.as_str(), found.own_name.as_deref()), ("Ann from work", Some("annie")));
        assert_eq!(s.chats("+65 9123-4567", 1).unwrap().len(), 1);
        assert_eq!(s.chats("9123 4567", 1).unwrap().len(), 1);
    }

    #[test]
    fn knows_when_the_user_last_wrote_themselves() {
        let mut s = store();
        s.add(&[mine("a", ANN, NOW, "hey"), mine("b", ANN, NOW + 5, "Clanker: hi"), mine("c", GROUP, NOW, "Clanker: hi")]).unwrap();
        let at = s.user_wrote([ANN, GROUP].map(String::from).into_iter()).unwrap();
        assert_eq!(at, HashMap::from([(ANN.to_string(), NOW)]));
    }

    #[test]
    fn the_users_own_chat_says_so() {
        let mut s = store();
        s.add(&[mine("a", ANN, NOW, "buy milk")]).unwrap();
        s.link_ids(ANN_LID, ANN).unwrap();
        s.set_name(ANN, "Dani", 2).unwrap();
        let mut ids = s.set_me(ANN).unwrap();
        ids.sort();
        assert_eq!(ids, [ANN, ANN_LID]);
        assert_eq!(s.chats("", 1).unwrap()[0].name, SELF_NAME);
        assert_eq!(s.messages(ANN, None, 1).unwrap()[0].chat_name, SELF_NAME);
    }

    #[test]
    fn a_masked_number_is_not_a_name() {
        let mut s = store();
        s.add(&[msg("a", ANN, NOW, "x")]).unwrap();
        s.set_name(ANN, "annie", 1).unwrap();
        s.set_name(ANN, "+65∙∙∙∙∙∙67", 2).unwrap();
        assert_eq!(s.chats("annie", 1).unwrap()[0].name, "annie");
        assert_eq!(s.messages(ANN, None, 1).unwrap()[0].sender_name, "annie");
        s.set_name(ANN, "Ann ✨*", 2).unwrap();
        assert_eq!(s.chats("", 1).unwrap()[0].name, "Ann ✨*");
    }

    #[test]
    fn a_contacts_name_survives_joining_their_ids() {
        let mut s = store();
        s.add(&[msg("a", ANN, NOW, "x")]).unwrap();
        s.set_name(ANN, "annie", 1).unwrap();
        s.set_name(ANN_LID, "Ann from work", 2).unwrap();
        s.link_ids(ANN_LID, ANN).unwrap();
        assert_eq!(s.chats("", 1).unwrap()[0].name, "Ann from work");
    }

    #[test]
    fn names_kept_the_old_way_come_along_without_the_masked_ones() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(&format!(
            "CREATE TABLE names (id TEXT PRIMARY KEY, name TEXT NOT NULL, rank INTEGER NOT NULL);
             INSERT INTO names VALUES ('{ANN}', 'Ann from work', 2), ('{GROUP}', '+65∙∙∙∙∙∙67', 2);"
        ))
        .unwrap();
        let mut s = Store::with(db).unwrap();
        s.add(&[msg("a", ANN, NOW, "x"), msg("b", GROUP, NOW - 1, "y")]).unwrap();
        let names: Vec<_> = s.chats("", 9).unwrap().into_iter().map(|c| c.name).collect();
        assert_eq!(names, ["Ann from work", "Unnamed group"]);
    }

    #[test]
    fn unanswered_leaves_out_history_and_what_was_answered() {
        let mut s = store();
        s.add(&[NewMessage { live: false, ..msg("old", ANN, NOW - 9, "old") }]).unwrap();
        let from = s.last_seq().unwrap();
        s.add(&[msg("a", ANN, NOW, "hi"), msg("g", GROUP, NOW, "all"), msg("bot", ANN, NOW, "Clanker: hi"), mine("m", GROUP, NOW - 1, "ok")]).unwrap();
        let ids = |after| s.unanswered(after, 50, true, "Clanker").unwrap().into_iter().map(|m| m.id).collect::<Vec<_>>();
        assert_eq!(ids(0), ["a"]);
        assert_eq!(ids(from), ["a"]);
        assert!(ids(s.last_seq().unwrap()).is_empty());
    }
}
