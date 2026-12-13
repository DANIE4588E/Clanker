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
    /// Read and search files only.
    Read,
    /// Everything, but the device using it asks its user before each change or command. The host
    /// can't see that prompt, so it treats this as full access; the asking happens on the client.
    #[default]
    Ask,
    /// Read, write and run commands without asking.
    Full,
}

impl Permission {
    pub fn can_write(self) -> bool {
        !matches!(self, Permission::Read)
    }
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
    /// The paired device's own Clanker device id, once it has said hello.
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub platform: Option<String>,
    /// False until the device first connects with the pairing code.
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
    #[serde(skip)]
    file: PathBuf,
}

fn default_port() -> u16 {
    DEFAULT_LAN_PORT
}

impl HostState {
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
                file: PathBuf::new(),
            },
            Err(e) => return Err(e.into()),
        };
        state.file = file;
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
