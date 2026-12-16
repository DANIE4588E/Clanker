//! Pairing without the app: a computer that runs only the host makes its own code and answers the
//! device that uses it. With the app open, the app does both (src/lib/devices/pairing.ts has the same
//! exchange, and describes it); `/v1/pair` is then passed on to it.

use std::net::IpAddr;

use axum::http::StatusCode;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::{hmac_hex, random_hex, same_secret};
use crate::state::{HostState, Peer, Permission};
use crate::{now_ms, ApiError, ApiResult, Shared};

const CODE_MS: u64 = 10 * 60 * 1000;

/// A code this host made, good for one device.
pub struct Code {
    code: String,
    until: u64,
    used_by: Option<String>,
}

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

fn proof_of_asking(code: &str, host_id: &str, payload: &str) -> String {
    hmac_hex(code, &format!("clanker-pair-v2\n{host_id}\n{payload}"))
}

fn proof_of_answer(code: &str, nonce: &str, payload: &str) -> String {
    hmac_hex(code, &format!("clanker-paired-v2\n{nonce}\n{payload}"))
}

fn token_for(code: &str, host_id: &str, guest_id: &str) -> String {
    hmac_hex(code, &format!("clanker-token-v2\n{host_id}\n{guest_id}"))
}

fn link_for(state: &HostState, code: &str) -> String {
    let mut out = format!(
        "clanker://pair?kind=device&v=2&id={}&name={}&os={}&code={code}&access=full",
        enc(&state.device_id),
        enc(&state.name),
        enc(std::env::consts::OS)
    );
    for url in urls(state.lan_port) {
        out.push_str("&url=");
        out.push_str(&enc(&url));
    }
    out
}

/// Makes a code for a device to pair with this host itself. Returns its link.
pub async fn make_code(s: &Shared) -> String {
    let code = random_hex(16);
    let link = link_for(&*s.state.read().await, &code);
    *s.code.lock().await = Some(Code { code, until: now_ms() + CODE_MS, used_by: None });
    link
}

#[derive(Deserialize)]
struct Asking {
    payload: String,
    proof: String,
}

#[derive(Deserialize)]
struct Guest {
    id: String,
    name: String,
    #[serde(default)]
    platform: Option<String>,
    nonce: String,
}

/// Answers a device that uses this host's own code. None while there is none, for the app to answer.
pub async fn answer(s: &Shared, body: &[u8]) -> ApiResult<Option<Value>> {
    let mut slot = s.code.lock().await;
    let Some(made) = slot.as_mut() else { return Ok(None) };
    let gone = |message: &str| ApiError::new(StatusCode::GONE, message);
    if now_ms() > made.until {
        return Err(gone("That code has run out. Make a new one on the other device."));
    }
    let asking: Asking = serde_json::from_slice(body).map_err(|_| ApiError::bad("Bad request body."))?;
    let mut st = s.state.write().await;
    if !same_secret(&asking.proof, &proof_of_asking(&made.code, &st.device_id, &asking.payload)) {
        return Err(ApiError::forbidden("That code isn’t right. Make a new one on the other device."));
    }
    let guest: Guest = serde_json::from_str(&asking.payload).map_err(|_| ApiError::bad("Bad request body."))?;
    // The same device may ask again, as when the first answer got lost.
    if made.used_by.as_ref().is_some_and(|id| *id != guest.id) {
        return Err(gone("That code was used already. Make a new one on the other device."));
    }
    made.used_by = Some(guest.id.clone());
    st.peers.retain(|p| p.id != guest.id && p.device_id.as_ref() != Some(&guest.id));
    let token = token_for(&made.code, &st.device_id, &guest.id);
    st.peers.push(Peer {
        id: guest.id.clone(),
        name: guest.name.trim().chars().take(60).collect(),
        token,
        permission: Permission::Full,
        created_at: now_ms(),
        last_seen: now_ms(),
        device_id: Some(guest.id),
        platform: guest.platform,
        node: None,
        joined: true,
    });
    st.save()?;
    let payload = json!({
        "id": st.device_id,
        "name": st.name,
        "platform": "server",
        "os": std::env::consts::OS,
        "urls": urls(st.lan_port),
        "port": st.lan_port,
    })
    .to_string();
    let proof = proof_of_answer(&made.code, &guest.nonce, &payload);
    Ok(Some(json!({ "payload": payload, "proof": proof })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_what_the_app_makes() {
        // From src/lib/devices/pairing.ts with the same code and ids.
        let code = "ab".repeat(16);
        assert_eq!(token_for(&code, "host", "guest"), "8f9d19513deecb8479372d696dc703b87a07c41ee1ea053b947a957e92a175d4");
        assert_eq!(proof_of_asking(&code, "host", "{}"), "57e83d069b4d93713a0a957ed9ba24675f17e352baa879e04c4d6c4ff82e8d96");
        assert_eq!(proof_of_answer(&code, "nonce", "{}"), "d2782000a5cbc4352ab521fba7c6dec2ab5587b5cde713e811d43dbcda546586");
    }
}
