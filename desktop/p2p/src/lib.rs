//! Reaches paired devices from any network, without addresses: each device has a key, and iroh finds
//! the one with a given key and connects to it, directly where it can and through a relay otherwise.
//! Everything on the way is encrypted between the two devices.
//!
//! It only carries what the devices say to each other already. For a paired device there is a port on
//! this one's loopback; what's written there comes out at the other device's own listener, whose API
//! (signed requests, see desktop/host/src/auth.rs) stays as it is. So a device that can be reached this way
//! simply has one more address, `http://127.0.0.1:<port>`.
//!
//! Finding each other goes through servers run by the makers of iroh (n0): they learn this device's
//! key and network address, and when it connects to whom, though not what is said.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use iroh::address_lookup::{PkarrPublisher, PkarrResolver};
use iroh::dns::{BoxIter, DnsError, DnsResolver, Resolver, TxtRecordData};
use iroh::endpoint::{default_relay_mode, presets, Connection, RecvStream, SendStream};
use iroh::{Endpoint, EndpointAddr, EndpointId, SecretKey};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

const ALPN: &[u8] = b"clanker/device/1";
const CONNECT: Duration = Duration::from_secs(20);

/// How a paired device is connected right now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    Direct,
    Relayed,
}

impl Route {
    pub fn as_str(self) -> &'static str {
        match self {
            Route::Direct => "direct",
            Route::Relayed => "relay",
        }
    }
}

pub struct Node {
    endpoint: Endpoint,
    peers: Mutex<HashMap<EndpointId, Peer>>,
    /// The port here of the device API, for what comes in.
    target: u16,
    accepting: Mutex<Option<JoinHandle<()>>>,
}

/// A paired device. Anyone else who connects is turned away.
struct Peer {
    port: u16,
    listening: JoinHandle<()>,
    /// The connection this device made. Locked while connecting, so requests at once share one.
    conn: Arc<tokio::sync::Mutex<Option<Connection>>>,
    /// The ones it made to this device.
    incoming: Vec<Connection>,
}

impl Drop for Peer {
    fn drop(&mut self) {
        self.listening.abort();
        for conn in self.incoming.drain(..) {
            conn.close(0u32.into(), b"unpaired");
        }
        let conn = self.conn.clone();
        if let Ok(rt) = tokio::runtime::Handle::try_current() {
            rt.spawn(async move {
                if let Some(conn) = conn.lock().await.take() {
                    conn.close(0u32.into(), b"unpaired");
                }
            });
        };
    }
}

pub fn new_secret() -> [u8; 32] {
    SecretKey::generate().to_bytes()
}

impl Node {
    /// Starts being reachable, as the device with this secret key. `target` is the device API's port.
    pub async fn start(secret: [u8; 32], target: u16) -> Result<Arc<Self>> {
        // What presets::N0 sets up, less its lookups over DNS: those need a kind of record the
        // system can't look up, and the same is asked over HTTPS anyway.
        let builder = Endpoint::builder(presets::Minimal)
            .dns_resolver(DnsResolver::custom(SystemDns))
            .address_lookup(PkarrPublisher::n0_dns())
            .address_lookup(PkarrResolver::n0_dns())
            .relay_mode(default_relay_mode());
        Self::with(builder, secret, target).await
    }

    async fn with(builder: iroh::endpoint::Builder, secret: [u8; 32], target: u16) -> Result<Arc<Self>> {
        let endpoint = builder
            .secret_key(SecretKey::from_bytes(&secret))
            .alpns(vec![ALPN.to_vec()])
            .bind()
            .await
            .map_err(|e| anyhow!("{e:#}"))?;
        let node = Arc::new(Self { endpoint, peers: Default::default(), target, accepting: Default::default() });
        let weak = Arc::downgrade(&node);
        let endpoint = node.endpoint.clone();
        let task = tokio::spawn(async move {
            while let Some(incoming) = endpoint.accept().await {
                let Some(node) = weak.upgrade() else { break };
                tokio::spawn(async move {
                    if let Ok(conn) = incoming.await {
                        node.serve(conn).await;
                    }
                });
            }
        });
        *node.accepting.lock().unwrap() = Some(task);
        Ok(node)
    }

    /// What other devices find this one by.
    pub fn id(&self) -> String {
        self.endpoint.id().to_string()
    }

    /// Sets which devices may connect, and opens a port here for each. Ids that aren't any are left out.
    pub async fn set_peers(self: &Arc<Self>, ids: &[String]) -> Result<()> {
        let wanted: HashSet<EndpointId> = ids.iter().filter_map(|id| id.parse().ok()).filter(|id| *id != self.endpoint.id()).collect();
        self.set_addrs(wanted.into_iter().map(EndpointAddr::new).collect()).await
    }

    async fn set_addrs(self: &Arc<Self>, addrs: Vec<EndpointAddr>) -> Result<()> {
        let gone: Vec<Peer> = {
            let mut peers = self.peers.lock().unwrap();
            let gone: Vec<EndpointId> = peers.keys().filter(|id| !addrs.iter().any(|a| a.id == **id)).copied().collect();
            gone.iter().filter_map(|id| peers.remove(id)).collect()
        };
        drop(gone);
        for addr in addrs {
            if self.peers.lock().unwrap().contains_key(&addr.id) {
                continue;
            }
            // Only for programs on this device, and what they send still has to be signed.
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
            let port = listener.local_addr()?.port();
            let conn = Arc::new(tokio::sync::Mutex::new(None));
            let listening = tokio::spawn(listen(listener, self.endpoint.clone(), addr.clone(), conn.clone()));
            let peer = Peer { port, listening, conn, incoming: vec![] };
            self.peers.lock().unwrap().insert(addr.id, peer);
        }
        Ok(())
    }

    /// The port here that leads to each device.
    pub fn ports(&self) -> HashMap<String, u16> {
        self.peers.lock().unwrap().iter().map(|(id, p)| (id.to_string(), p.port)).collect()
    }

    /// How each device is connected, for those that are.
    pub fn routes(&self) -> HashMap<String, Route> {
        let peers = self.peers.lock().unwrap();
        peers
            .iter()
            .filter_map(|(id, p)| {
                let out = p.conn.try_lock().ok().and_then(|c| c.clone());
                let route = out.iter().chain(&p.incoming).filter(|c| c.close_reason().is_none()).find_map(route)?;
                Some((id.to_string(), route))
            })
            .collect()
    }

    /// Says that the network changed, where the system doesn't tell (Android).
    pub async fn network_changed(&self) {
        self.endpoint.network_change().await;
    }

    pub async fn stop(&self) {
        if let Some(task) = self.accepting.lock().unwrap().take() {
            task.abort();
        }
        let peers = std::mem::take(&mut *self.peers.lock().unwrap());
        drop(peers);
        self.endpoint.close().await;
    }

    /// Passes a connection's requests on to the device API, if it's from a paired device.
    async fn serve(self: Arc<Self>, conn: Connection) {
        {
            let mut peers = self.peers.lock().unwrap();
            let Some(peer) = peers.get_mut(&conn.remote_id()) else {
                conn.close(1u32.into(), b"not paired");
                return;
            };
            peer.incoming.retain(|c| c.close_reason().is_none());
            peer.incoming.push(conn.clone());
        }
        let target = SocketAddr::from((Ipv4Addr::LOCALHOST, self.target));
        // Not holding on to the node for as long as the connection lasts.
        drop(self);
        while let Ok((send, recv)) = conn.accept_bi().await {
            tokio::spawn(async move {
                if let Ok(stream) = TcpStream::connect(target).await {
                    carry(stream, send, recv).await;
                }
            });
        }
    }
}

/// Looks names up as every other program does. iroh's own DNS client asks the network's server itself,
/// which some home routers leave unanswered, and on Android it has to be told which server that is.
#[derive(Debug)]
struct SystemDns;

type Found<T> = Pin<Box<dyn Future<Output = Result<BoxIter<T>, DnsError>> + Send>>;

async fn system_lookup(host: String) -> std::io::Result<Vec<IpAddr>> {
    let host = host.trim_end_matches('.').to_string();
    Ok(tokio::net::lookup_host((host, 0)).await?.map(|a| a.ip()).collect())
}

fn failed(e: std::io::Error) -> DnsError {
    n0_error::AnyError::from_std(e).into()
}

impl Resolver for SystemDns {
    fn lookup_ipv4(&self, host: String) -> Found<Ipv4Addr> {
        Box::pin(async move {
            let all = system_lookup(host).await.map_err(failed)?;
            Ok(Box::new(all.into_iter().filter_map(|ip| if let IpAddr::V4(v4) = ip { Some(v4) } else { None })) as BoxIter<_>)
        })
    }

    fn lookup_ipv6(&self, host: String) -> Found<Ipv6Addr> {
        Box::pin(async move {
            let all = system_lookup(host).await.map_err(failed)?;
            Ok(Box::new(all.into_iter().filter_map(|ip| if let IpAddr::V6(v6) = ip { Some(v6) } else { None })) as BoxIter<_>)
        })
    }

    fn lookup_txt(&self, _: String) -> Found<TxtRecordData> {
        Box::pin(async { Err(failed(std::io::ErrorKind::Unsupported.into())) })
    }

    fn clear_cache(&self) {}

    fn reset(&self) -> Box<dyn Resolver> {
        Box::new(SystemDns)
    }
}

fn route(conn: &Connection) -> Option<Route> {
    conn.paths().iter().find(|p| p.is_selected()).map(|p| if p.is_relay() { Route::Relayed } else { Route::Direct })
}

async fn listen(listener: TcpListener, endpoint: Endpoint, addr: EndpointAddr, conn: Arc<tokio::sync::Mutex<Option<Connection>>>) {
    loop {
        let Ok((stream, _)) = listener.accept().await else {
            tokio::time::sleep(Duration::from_millis(200)).await;
            continue;
        };
        let (endpoint, addr, conn) = (endpoint.clone(), addr.clone(), conn.clone());
        tokio::spawn(async move {
            // Unreachable: closing the connection makes the request fail, as at any other address.
            if let Ok((send, recv)) = open(&endpoint, addr, &conn).await {
                carry(stream, send, recv).await;
            }
        });
    }
}

/// A stream to the device over the connection there is, or a new one.
async fn open(endpoint: &Endpoint, addr: EndpointAddr, slot: &tokio::sync::Mutex<Option<Connection>>) -> Result<(SendStream, RecvStream)> {
    let conn = {
        let mut slot = slot.lock().await;
        match slot.as_ref().filter(|c| c.close_reason().is_none()) {
            Some(conn) => conn.clone(),
            None => {
                *slot = None;
                let conn = tokio::time::timeout(CONNECT, endpoint.connect(addr, ALPN)).await.context("timed out")?.map_err(|e| anyhow!("{e:#}"))?;
                slot.insert(conn).clone()
            }
        }
    };
    Ok(conn.open_bi().await?)
}

async fn carry(mut stream: TcpStream, send: SendStream, recv: RecvStream) {
    let _ = stream.set_nodelay(true);
    let mut far = tokio::io::join(recv, send);
    let _ = tokio::io::copy_bidirectional(&mut stream, &mut far).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// A device API that answers everything with its name and what it got.
    async fn api(name: &'static str) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let mut got = vec![];
                    s.read_to_end(&mut got).await.unwrap();
                    s.write_all(format!("{name}:").as_bytes()).await.unwrap();
                    s.write_all(&got).await.unwrap();
                });
            }
        });
        port
    }

    async fn ask(port: u16, what: &[u8]) -> Vec<u8> {
        let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        s.write_all(what).await.unwrap();
        s.shutdown().await.unwrap();
        let mut out = vec![];
        let _ = s.read_to_end(&mut out).await;
        out
    }

    /// A node that uses no servers, at an address known beforehand.
    async fn node(name: &'static str) -> (Arc<Node>, EndpointAddr) {
        let node = Node::with(Endpoint::builder(presets::Minimal).relay_mode(iroh::RelayMode::Disabled), new_secret(), api(name).await).await.unwrap();
        let port = node.endpoint.bound_sockets().into_iter().find(|a| a.is_ipv4()).unwrap().port();
        let addr = EndpointAddr::new(node.endpoint.id()).with_ip_addr(([127, 0, 0, 1], port).into());
        (node, addr)
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn carries_requests_both_ways_between_paired_devices() {
        let ((a, at_a), (b, at_b)) = (node("a").await, node("b").await);
        a.set_addrs(vec![at_b]).await.unwrap();
        b.set_addrs(vec![at_a]).await.unwrap();
        let big: Vec<u8> = (0..3_000_000u32).map(|n| n as u8).collect();
        assert_eq!(ask(a.ports()[&b.id()], &big).await, [b"b:".as_slice(), &big].concat());
        assert_eq!(ask(b.ports()[&a.id()], b"hi").await, b"a:hi");
        assert_eq!(a.routes().get(&b.id()), Some(&Route::Direct));
        // Requests at once each get their own answer.
        let port = a.ports()[&b.id()];
        let all: Vec<_> = (0..20).map(|n| tokio::spawn(async move { ask(port, format!("{n}").as_bytes()).await == format!("b:{n}").into_bytes() })).collect();
        for one in all {
            assert!(one.await.unwrap());
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn turns_away_devices_that_arent_paired() {
        let ((a, _), (b, at_b)) = (node("a").await, node("b").await);
        a.set_addrs(vec![at_b.clone()]).await.unwrap();
        assert_eq!(ask(a.ports()[&b.id()], b"hi").await, b"");
        // Once it is, it works, and stops working when it's unpaired.
        b.set_peers(&[a.id()]).await.unwrap();
        assert_eq!(ask(a.ports()[&b.id()], b"hi").await, b"b:hi");
        b.set_peers(&[]).await.unwrap();
        assert_eq!(ask(a.ports()[&b.id()], b"hi").await, b"");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn connects_again_when_the_other_device_restarted() {
        let secret = new_secret();
        let start = || Node::with(Endpoint::builder(presets::Minimal).relay_mode(iroh::RelayMode::Disabled), secret, 1);
        let (a, at_a) = node("a").await;
        let b = start().await.unwrap();
        let at = |n: &Node| {
            let port = n.endpoint.bound_sockets().into_iter().find(|a| a.is_ipv4()).unwrap().port();
            EndpointAddr::new(n.endpoint.id()).with_ip_addr(([127, 0, 0, 1], port).into())
        };
        b.set_addrs(vec![at_a.clone()]).await.unwrap();
        a.set_addrs(vec![at(&b)]).await.unwrap();
        assert_eq!(ask(b.ports()[&a.id()], b"1").await, b"a:1");
        b.stop().await;
        let b = start().await.unwrap();
        b.set_addrs(vec![at_a]).await.unwrap();
        assert_eq!(ask(b.ports()[&a.id()], b"2").await, b"a:2");
    }

    /// Over the internet, through n0's servers: `cargo test -p clanker-p2p -- --ignored --nocapture`.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn finds_the_other_device_by_its_key_alone() {
        let _ = tracing_subscriber::fmt().with_env_filter(tracing_subscriber::EnvFilter::from_default_env()).with_test_writer().try_init();
        let a = Node::start(new_secret(), api("a").await).await.unwrap();
        let b = Node::start(new_secret(), api("b").await).await.unwrap();
        tokio::time::timeout(Duration::from_secs(20), async { tokio::join!(a.endpoint.online(), b.endpoint.online()) }).await.expect("no relay");
        a.set_peers(&[b.id()]).await.unwrap();
        b.set_peers(&[a.id()]).await.unwrap();
        for n in 0..10 {
            let started = std::time::Instant::now();
            assert_eq!(ask(a.ports()[&b.id()], b"hi").await, b"b:hi", "try {n}");
            println!("{n}: {:?} {:?}", started.elapsed(), a.routes().get(&b.id()));
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    }
}
