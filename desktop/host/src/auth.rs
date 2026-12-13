//! Request signing for the device API, the same scheme as Clanker's remote bridge
//! (src/lib/remote/signing.ts and tools/remote-bridge/src/protocol.mjs).
//!
//! A peer signs `clanker-v1\nMETHOD\npath?query\ntimestamp\nnonce\nhostDeviceId\nbodySha256` with
//! HMAC-SHA256 under its token, and names itself in `X-Clanker-Peer` so the host knows which token to
//! check with. The token never travels. The host signs its `/v1/info` reply back over the nonce,
//! which is how a device tells this host from another server at a saved address.

use std::collections::{HashMap, VecDeque};

use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use hmac::{Hmac, Mac};
use rand::RngCore;
use sha2::{Digest, Sha256};

use crate::{now_ms, ApiError};

pub const EMPTY_SHA256: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
pub const UNSIGNED_PAYLOAD: &str = "UNSIGNED-PAYLOAD";
/// How far a request's clock may be from the host's.
pub const WINDOW_MS: u64 = 5 * 60 * 1000;

pub fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::thread_rng().fill_bytes(&mut buf);
    hex::encode(buf)
}

pub fn sha256_hex(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

pub fn hmac_hex(key: &str, message: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).expect("HMAC takes any key length");
    mac.update(message.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// Compares without stopping at the first difference.
pub fn same_secret(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let mut diff = a.len() ^ b.len();
    for i in 0..a.len().max(b.len()) {
        diff |= (*a.get(i).unwrap_or(&0) ^ *b.get(i).unwrap_or(&0)) as usize;
    }
    diff == 0
}

pub fn request_signature(token: &str, method: &str, path: &str, timestamp: &str, nonce: &str, host_id: &str, body_hash: &str) -> String {
    let message = ["clanker-v1", method, path, timestamp, nonce, host_id, body_hash].join("\n");
    format!("v1={}", hmac_hex(token, &message))
}

pub fn response_signature(token: &str, nonce: &str, host_id: &str, body: &[u8]) -> String {
    let message = ["clanker-resp-v1", nonce, host_id, &sha256_hex(body)].join("\n");
    format!("v1={}", hmac_hex(token, &message))
}

/// Nonces seen inside the signature window; the oldest go first when it is full.
#[derive(Default)]
pub struct ReplayCache {
    seen: HashMap<String, u64>,
    order: VecDeque<String>,
}

impl ReplayCache {
    const MAX: usize = 20_000;

    /// False when the nonce was already used and is still inside its window.
    pub fn add(&mut self, nonce: &str, expires_at: u64, now: u64) -> bool {
        if let Some(&exp) = self.seen.get(nonce) {
            if exp > now {
                return false;
            }
        }
        while self.order.len() >= Self::MAX {
            if let Some(old) = self.order.pop_front() {
                self.seen.remove(&old);
            }
        }
        while let Some(front) = self.order.front() {
            match self.seen.get(front) {
                Some(&exp) if exp > now => break,
                _ => {
                    let old = self.order.pop_front().unwrap();
                    self.seen.remove(&old);
                }
            }
        }
        self.seen.insert(nonce.to_string(), expires_at);
        self.order.push_back(nonce.to_string());
        true
    }
}

fn header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|v| v.to_str().ok())
}

fn auth_error(message: &str, code: &str) -> ApiError {
    let mut e = ApiError::new(StatusCode::UNAUTHORIZED, message);
    e.headers.push((HeaderName::from_static("x-clanker-auth"), HeaderValue::from_static("v1")));
    e.headers.push((
        HeaderName::from_static("x-clanker-time"),
        HeaderValue::from_str(&now_ms().to_string()).unwrap(),
    ));
    e.headers.push((HeaderName::from_static("x-clanker-error"), HeaderValue::from_str(code).unwrap()));
    e
}

/// What a verified request carries forward.
#[derive(Clone, Debug)]
pub struct Verified {
    pub peer_id: String,
    pub nonce: String,
    pub body_hash: String,
}

/// Checks a request's signature against the peer's token. `body` is the buffered body, or None for
/// a streamed upload (which must then be signed as UNSIGNED-PAYLOAD).
pub fn verify(
    headers: &HeaderMap,
    method: &str,
    path_and_query: &str,
    host_id: &str,
    token_of: impl Fn(&str) -> Option<String>,
    body: Option<&[u8]>,
    replay: &mut ReplayCache,
) -> Result<Verified, ApiError> {
    let peer_id = header(headers, "x-clanker-peer").ok_or_else(|| auth_error("This device isn't paired with this host.", "unpaired"))?;
    let signature = header(headers, "x-clanker-signature").ok_or_else(|| auth_error("This request is not signed.", "unsigned"))?;
    let timestamp = header(headers, "x-clanker-timestamp").unwrap_or("");
    let nonce = header(headers, "x-clanker-nonce").unwrap_or("");
    let body_hash = header(headers, "x-clanker-content-sha256").unwrap_or(EMPTY_SHA256);
    let claimed_host = header(headers, "x-clanker-bridge").unwrap_or("");
    let well_formed = !timestamp.is_empty()
        && timestamp.len() <= 16
        && timestamp.bytes().all(|b| b.is_ascii_digit())
        && (32..=128).contains(&nonce.len())
        && nonce.bytes().all(|b| b.is_ascii_hexdigit())
        && (body_hash == UNSIGNED_PAYLOAD || (body_hash.len() == 64 && body_hash.bytes().all(|b| b.is_ascii_hexdigit())));
    if !well_formed {
        return Err(auth_error("Malformed request signature.", "bad_signature"));
    }
    if claimed_host != host_id {
        let mut e = ApiError::new(StatusCode::CONFLICT, "This address now belongs to a different Clanker host.");
        e.headers.push((HeaderName::from_static("x-clanker-error"), HeaderValue::from_static("wrong_host")));
        return Err(e);
    }
    let token = token_of(peer_id).ok_or_else(|| auth_error("This device was removed from the host. Pair it again.", "unpaired"))?;
    let expected = request_signature(&token, method, path_and_query, timestamp, nonce, host_id, body_hash);
    if !same_secret(signature, &expected) {
        return Err(auth_error("Invalid request signature. Pair the device again.", "bad_signature"));
    }
    let now = now_ms();
    let ts: u64 = timestamp.parse().unwrap_or(0);
    if now.abs_diff(ts) > WINDOW_MS {
        return Err(auth_error("This device's clock is too far from the host's.", "clock"));
    }
    match body {
        Some(bytes) => {
            if body_hash == UNSIGNED_PAYLOAD || sha256_hex(bytes) != body_hash {
                return Err(auth_error("Request body does not match its signature.", "bad_signature"));
            }
        }
        None => {
            if body_hash != UNSIGNED_PAYLOAD && body_hash != EMPTY_SHA256 {
                return Err(auth_error("Streamed bodies are signed as UNSIGNED-PAYLOAD.", "bad_signature"));
            }
        }
    }
    if !replay.add(nonce, ts + WINDOW_MS, now) {
        return Err(auth_error("This request was already used.", "replayed"));
    }
    Ok(Verified { peer_id: peer_id.to_string(), nonce: nonce.to_string(), body_hash: body_hash.to_string() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_the_app_scheme() {
        // Same inputs as the app's signing.ts produces for a GET /v1/info.
        let sig = request_signature("k", "GET", "/v1/info", "1700000000000", &"a".repeat(32), "host", EMPTY_SHA256);
        let message = format!("clanker-v1\nGET\n/v1/info\n1700000000000\n{}\nhost\n{}", "a".repeat(32), EMPTY_SHA256);
        assert_eq!(sig, format!("v1={}", hmac_hex("k", &message)));
        assert_eq!(sha256_hex(b""), EMPTY_SHA256);
    }

    #[test]
    fn replay_is_refused_inside_the_window() {
        let mut c = ReplayCache::default();
        assert!(c.add("n", 100, 0));
        assert!(!c.add("n", 100, 50));
        assert!(c.add("n", 300, 200));
    }
}
