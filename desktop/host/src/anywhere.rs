//! Reaching paired devices from any network, without an address, VPN or router setup (experimental,
//! off unless the user turns it on). `clanker-p2p` makes the connections; this decides when, and
//! between whom. What goes over them is the same signed device API as on the local network.

use std::collections::HashMap;
use std::sync::Arc;

use clanker_p2p::Node;
use serde_json::{json, Value};
use tokio::sync::RwLock;

use crate::Shared;

#[derive(Default)]
pub struct Anywhere {
    node: RwLock<Option<Arc<Node>>>,
    error: RwLock<Option<String>>,
    /// One restart at a time.
    turn: tokio::sync::Mutex<()>,
}

impl Anywhere {
    pub async fn stop(&self) {
        if let Some(node) = self.node.write().await.take() {
            node.stop().await;
        }
    }
}

/// Starts or stops it to match the settings. It leads to the listener on the network, so it's only
/// there with that.
pub async fn restart(s: &Shared) {
    let _turn = s.anywhere.turn.lock().await;
    s.anywhere.stop().await;
    *s.anywhere.error.write().await = None;
    let start = async {
        let (key, port) = {
            let mut st = s.state.write().await;
            if !st.anywhere || !st.lan_enabled {
                return anyhow::Ok(());
            }
            if st.node_key.is_empty() {
                st.node_key = hex::encode(clanker_p2p::new_secret());
                st.save()?;
            }
            (st.node_key.clone(), st.lan_port)
        };
        let key: [u8; 32] = hex::decode(key)?.try_into().map_err(|_| anyhow::anyhow!("its saved key is damaged"))?;
        *s.anywhere.node.write().await = Some(Node::start(key, port).await?);
        Ok(())
    };
    if let Err(e) = start.await {
        *s.anywhere.error.write().await = Some(format!("{e:#}"));
        return;
    }
    set_peers(s).await;
}

/// Lets in the devices that are paired, and no others.
pub async fn set_peers(s: &Shared) {
    let nodes: Vec<String> = s.state.read().await.peers.iter().filter_map(|p| p.node.clone()).collect();
    if let Some(node) = s.anywhere.node.read().await.as_ref() {
        if let Err(e) = node.set_peers(&nodes).await {
            *s.anywhere.error.write().await = Some(format!("{e:#}"));
        }
    }
}

/// What's known of each device by its node, under the device's id.
async fn by_device<T>(s: &Shared, of: HashMap<String, T>) -> HashMap<String, T> {
    let st = s.state.read().await;
    let mut of = of;
    st.peers.iter().filter_map(|p| Some((p.device_id.clone()?, of.remove(p.node.as_ref()?)?))).collect()
}

/// The address here that leads to each device.
pub async fn urls(s: &Shared) -> HashMap<String, String> {
    let ports = s.anywhere.node.read().await.as_ref().map(|n| n.ports()).unwrap_or_default();
    by_device(s, ports).await.into_iter().map(|(id, port)| (id, format!("http://127.0.0.1:{port}"))).collect()
}

pub async fn view(s: &Shared) -> Value {
    let (id, routes) = match s.anywhere.node.read().await.as_ref() {
        Some(n) => (Some(n.id()), n.routes()),
        None => (None, HashMap::new()),
    };
    let routes: HashMap<String, &str> = by_device(s, routes).await.into_iter().map(|(id, r)| (id, r.as_str())).collect();
    json!({ "id": id, "routes": routes, "error": s.anywhere.error.read().await.clone() })
}
