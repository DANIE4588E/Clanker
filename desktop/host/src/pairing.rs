//! Pairing codes: a clanker://pair link (shown as a QR code) carrying everything a device needs to
//! reach this host: its id, a fresh peer id and token, its name and its LAN addresses.

use std::net::IpAddr;

use crate::state::HostState;

/// LAN addresses other devices may reach this one at, most likely first.
pub fn lan_addresses() -> Vec<IpAddr> {
    let mut out: Vec<IpAddr> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter(|i| !i.is_loopback())
        .map(|i| i.ip())
        .filter(|ip| match ip {
            IpAddr::V4(v4) => !v4.is_link_local(),
            IpAddr::V6(_) => false,
        })
        .collect();
    // Home networks first (192.168/16, 10/8), then the rest (VPNs such as Tailscale's 100.64/10).
    out.sort_by_key(|ip| match ip {
        IpAddr::V4(v4) if v4.octets()[0] == 192 && v4.octets()[1] == 168 => 0,
        IpAddr::V4(v4) if v4.octets()[0] == 10 => 1,
        IpAddr::V4(v4) if v4.octets()[0] == 172 && (16..32).contains(&v4.octets()[1]) => 2,
        _ => 3,
    });
    out.dedup();
    out
}

pub fn urls(port: u16) -> Vec<String> {
    lan_addresses().into_iter().map(|ip| format!("http://{ip}:{port}")).collect()
}

fn enc(s: &str) -> String {
    percent_encoding::utf8_percent_encode(s, percent_encoding::NON_ALPHANUMERIC).to_string()
}

pub fn link(state: &HostState, peer_id: &str, token: &str) -> String {
    let mut out = format!(
        "clanker://pair?kind=device&bridge={}&peer={}&token={}&name={}&os={}",
        enc(&state.device_id),
        enc(peer_id),
        enc(token),
        enc(&state.name),
        enc(std::env::consts::OS)
    );
    for url in urls(state.lan_port) {
        out.push_str("&url=");
        out.push_str(&enc(&url));
    }
    out
}

pub fn qr_svg(text: &str) -> anyhow::Result<String> {
    let code = qrcode::QrCode::with_error_correction_level(text.as_bytes(), qrcode::EcLevel::L)?;
    Ok(code
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(240, 240)
        .quiet_zone(true)
        .dark_color(qrcode::render::svg::Color("#000000"))
        .light_color(qrcode::render::svg::Color("#ffffff"))
        .build())
}
