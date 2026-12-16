//! The host's saved settings: its identity, LAN sharing, shared folders and paired devices.
//! Kept in `<data>/host/state.json`. Peer tokens are in it in plain text, like the remote bridge's
//! state: the file sits in the user's own app data folder, which only that user can read.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::auth::random_hex;

pub const DEFAULT_LAN_PORT: u16 = 8790;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Permission {
    /// Only what the app itself answers, which is syncing: no files, no shell.
    Read,
    /// From older versions: full access, with the device using it asking its user before each change
    /// or command. The host can't see that prompt; the asking happens on the client.
    #[default]
    Ask,
    /// The shared folders, and running commands in them.
    Full,
}

impl Permission {
    pub fn uses_files(self) -> bool {
        !matches!(self, Permission::Read)
    }
}

/// What closing the desktop app's window does.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OnClose {
    /// Hides it in the tray, with everything that's running going on.
    Minimize,
    Exit,
}

/// What launching the desktop app shows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StartIn {
    #[default]
    Window,
    /// Only the tray icon; its window opens from there.
    Background,
}

/// A folder paired devices may use.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub path: String,
    #[serde(default)]
    pub label: String,
}

/// A device paired with this host: it holds `token` and signs its requests with it.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Peer {
    pub id: String,
    pub name: String,
    pub token: String,
    #[serde(default)]
    pub permission: Permission,
    pub created_at: u64,
    #[serde(default)]
    pub last_seen: u64,
    /// The paired device's own Clanker device id.
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub platform: Option<String>,
    /// What it's found by from any network (see clanker-p2p), when it's on there.
    #[serde(default)]
    pub node: Option<String>,
    /// False for one from an older version whose code was never used.
    #[serde(default)]
    pub joined: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostState {
    pub device_id: String,
    pub name: String,
    #[serde(default)]
    pub lan_enabled: bool,
    #[serde(default = "default_port")]
    pub lan_port: u16,
    #[serde(default)]
    pub folders: Vec<Folder>,
    #[serde(default)]
    pub peers: Vec<Peer>,
    /// Unset until the user picks (see `on_close`).
    #[serde(default)]
    pub on_close: Option<OnClose>,
    #[serde(default)]
    pub start_in: StartIn,
    /// The port the web version is served on, when it's free.
    #[serde(default = "default_web_port")]
    pub web_port: u16,
    /// What browsers that were let in to the web version hold (see `web`).
    #[serde(default)]
    pub web_key: String,
    /// Whether paired devices can reach this one from any network (see `anywhere`).
    #[serde(default)]
    pub anywhere: bool,
    /// The secret key it's found by there, in hex. Made when first turned on.
    #[serde(default)]
    pub node_key: String,
    #[serde(skip)]
    file: PathBuf,
}

fn default_port() -> u16 {
    DEFAULT_LAN_PORT
}

fn default_web_port() -> u16 {
    crate::web::DEFAULT_WEB_PORT
}

impl HostState {
    /// What closing the window does. Until the user picks, it stays in the tray only while paired
    /// devices may use this computer.
    pub fn on_close(&self) -> OnClose {
        self.on_close.unwrap_or(if self.lan_enabled { OnClose::Minimize } else { OnClose::Exit })
    }

    pub fn load_or_create(data_dir: &Path, default_name: &str) -> anyhow::Result<Self> {
        let dir = data_dir.join("host");
        std::fs::create_dir_all(&dir)?;
        let file = dir.join("state.json");
        let mut state = match std::fs::read_to_string(&file) {
            Ok(text) => serde_json::from_str::<HostState>(&text)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => HostState {
                device_id: random_hex(16),
                name: default_name.chars().take(60).collect(),
                lan_enabled: false,
                lan_port: DEFAULT_LAN_PORT,
                folders: vec![],
                peers: vec![],
                on_close: None,
                start_in: StartIn::default(),
                web_port: default_web_port(),
                web_key: String::new(),
                anywhere: false,
                node_key: String::new(),
                file: PathBuf::new(),
            },
            Err(e) => return Err(e.into()),
        };
        state.file = file;
        if state.web_key.is_empty() {
            state.web_key = random_hex(32);
        }
        state.save()?;
        Ok(state)
    }

    /// Writes the state atomically (a temp file renamed over the old one).
    pub fn save(&self) -> anyhow::Result<()> {
        let tmp = self.file.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(self)?)?;
        std::fs::rename(&tmp, &self.file)?;
        Ok(())
    }

    pub fn peer(&self, id: &str) -> Option<&Peer> {
        self.peers.iter().find(|p| p.id == id)
    }

    pub fn peer_mut(&mut self, id: &str) -> Option<&mut Peer> {
        self.peers.iter_mut().find(|p| p.id == id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closing_stays_in_the_tray_by_default_only_while_sharing() {
        // A file from before these settings.
        let mut st: HostState = serde_json::from_str(r#"{"deviceId":"a","name":"PC"}"#).unwrap();
        assert_eq!((st.on_close(), st.start_in), (OnClose::Exit, StartIn::Window));
        st.lan_enabled = true;
        assert_eq!(st.on_close(), OnClose::Minimize);
        st.on_close = Some(OnClose::Exit);
        assert_eq!(st.on_close(), OnClose::Exit);
    }
}
