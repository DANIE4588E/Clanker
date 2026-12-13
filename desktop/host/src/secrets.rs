//! The web build's `expo-secure-store`, in the OS keychain (Windows Credential Manager, macOS
//! Keychain, Secret Service on Linux). Windows caps a credential at 2560 bytes, so long values are
//! split over numbered entries with a header entry giving the count.

use keyring::Entry;

const CHUNK: usize = 1200;
const SPLIT_PREFIX: &str = "clanker-split:";

fn entry(service: &str, key: &str) -> keyring::Result<Entry> {
    Entry::new(service, key)
}

fn get_one(service: &str, key: &str) -> anyhow::Result<Option<String>> {
    match entry(service, key)?.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn delete_one(service: &str, key: &str) -> anyhow::Result<()> {
    match entry(service, key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.into()),
    }
}

pub fn get(service: &str, key: &str) -> anyhow::Result<Option<String>> {
    let Some(head) = get_one(service, key)? else { return Ok(None) };
    let Some(count) = head.strip_prefix(SPLIT_PREFIX) else { return Ok(Some(head)) };
    let count: usize = count.parse()?;
    let mut out = String::new();
    for i in 0..count {
        match get_one(service, &format!("{key}#{i}"))? {
            Some(part) => out.push_str(&part),
            None => return Ok(None),
        }
    }
    Ok(Some(out))
}

pub fn set(service: &str, key: &str, value: &str) -> anyhow::Result<()> {
    delete(service, key)?;
    if value.len() <= CHUNK {
        entry(service, key)?.set_password(value)?;
        return Ok(());
    }
    let mut parts = Vec::new();
    let mut current = String::new();
    for c in value.chars() {
        if current.len() + c.len_utf8() > CHUNK {
            parts.push(std::mem::take(&mut current));
        }
        current.push(c);
    }
    if !current.is_empty() {
        parts.push(current);
    }
    for (i, part) in parts.iter().enumerate() {
        entry(service, &format!("{key}#{i}"))?.set_password(part)?;
    }
    entry(service, key)?.set_password(&format!("{SPLIT_PREFIX}{}", parts.len()))?;
    Ok(())
}

pub fn delete(service: &str, key: &str) -> anyhow::Result<()> {
    if let Some(head) = get_one(service, key)? {
        if let Some(count) = head.strip_prefix(SPLIT_PREFIX) {
            for i in 0..count.parse::<usize>().unwrap_or(0) {
                delete_one(service, &format!("{key}#{i}"))?;
            }
        }
    }
    delete_one(service, key)
}
