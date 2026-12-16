//! Finds paired devices again after their addresses changed. While this host listens on the network
//! it announces its port and device id there (mDNS, `_clanker._tcp`) and notes the devices that do
//! the same, as phones do (modules/clanker-host). What's found is only an address to try: a device
//! still has to prove who it is.

use std::collections::{BTreeSet, HashMap};
use std::net::IpAddr;
use std::sync::{Arc, Mutex};

use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};

const TYPE: &str = "_clanker._tcp.local.";
/// Plenty for a home or an office, and a limit for a network with something odd on it.
const MAX_DEVICES: usize = 200;

type Found = Arc<Mutex<HashMap<String, Vec<String>>>>;

#[derive(Default)]
pub struct Discovery {
    daemon: Mutex<Option<ServiceDaemon>>,
    found: Found,
}

impl Discovery {
    /// Where each device was seen, by device id.
    pub fn found(&self) -> HashMap<String, Vec<String>> {
        self.found.lock().unwrap().clone()
    }

    /// Starts announcing and looking. Without it, saved addresses still work, so failing is only noted.
    pub fn start(&self, device_id: &str, port: u16, addresses: &[IpAddr]) {
        self.stop();
        match run(device_id, port, addresses, self.found.clone()) {
            Ok(daemon) => *self.daemon.lock().unwrap() = Some(daemon),
            Err(e) => eprintln!("clanker-host: can't look for devices on the network: {e}"),
        }
    }

    pub fn stop(&self) {
        if let Some(daemon) = self.daemon.lock().unwrap().take() {
            let _ = daemon.shutdown();
        }
        self.found.lock().unwrap().clear();
    }
}

fn run(device_id: &str, port: u16, addresses: &[IpAddr], found: Found) -> Result<ServiceDaemon, mdns_sd::Error> {
    let daemon = ServiceDaemon::new()?;
    let name = format!("clanker-{}", device_id.chars().take(12).collect::<String>());
    let own = ServiceInfo::new(TYPE, &name, &format!("{name}.local."), addresses, port, &[("id", device_id)][..])?;
    daemon.register(own.enable_addr_auto())?;
    let events = daemon.browse(TYPE)?;
    let own_id = device_id.to_string();
    // Ends when the daemon does.
    std::thread::spawn(move || {
        while let Ok(event) = events.recv() {
            let ServiceEvent::ServiceResolved(service) = event else { continue };
            let Some(id) = service.txt_properties.get_property_val_str("id").filter(|id| !id.is_empty() && *id != own_id) else { continue };
            let urls: BTreeSet<String> = service
                .addresses
                .iter()
                .map(|a| a.to_ip_addr())
                .filter(|a| matches!(a, IpAddr::V4(v4) if !v4.is_link_local() && !v4.is_loopback()))
                .map(|a| format!("http://{a}:{}", service.port))
                .collect();
            let mut found = found.lock().unwrap();
            if !urls.is_empty() && (found.len() < MAX_DEVICES || found.contains_key(id)) {
                found.insert(id.to_string(), urls.into_iter().collect());
            }
        }
    });
    Ok(daemon)
}
