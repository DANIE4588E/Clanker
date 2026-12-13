//! Turning the paths and file:// URIs clients send into real paths, and keeping peers inside the
//! folders they were given.

use std::path::{Component, Path, PathBuf};

use percent_encoding::percent_decode_str;

use crate::ApiError;

/// A `file://` URI (as the web build's `expo-file-system` has them) or a plain path, as a path.
/// Accepts `file:///C:/a%20b`, `/C:/a`, `C:\a`, `C:/a` and POSIX paths.
pub fn from_input(input: &str) -> PathBuf {
    let mut s = input.trim().to_string();
    if let Some(rest) = s.strip_prefix("file://") {
        s = percent_decode_str(rest).decode_utf8_lossy().into_owned();
    }
    if cfg!(windows) {
        // "/C:/x" (from a file:///C:/x URI) → "C:/x".
        let b = s.as_bytes();
        if b.len() >= 3 && b[0] == b'/' && b[1].is_ascii_alphabetic() && b[2] == b':' {
            s.remove(0);
        }
    }
    PathBuf::from(s)
}

/// The file:// URI of a path, percent-encoding what a URI can't hold.
pub fn to_uri(path: &Path, dir: bool) -> String {
    let mut s = path.to_string_lossy().replace('\\', "/");
    if !s.starts_with('/') {
        s.insert(0, '/');
    }
    let mut encoded = String::from("file://");
    for c in s.chars() {
        match c {
            'A'..='Z' | 'a'..='z' | '0'..='9' | '/' | '-' | '_' | '.' | '~' | ':' | '!' | '$' | '&' | '\'' | '(' | ')' | '*' | '+' | ',' | ';' | '=' | '@' => {
                encoded.push(c)
            }
            _ => {
                let mut buf = [0u8; 4];
                for b in c.encode_utf8(&mut buf).bytes() {
                    encoded.push_str(&format!("%{b:02X}"));
                }
            }
        }
    }
    if dir && !encoded.ends_with('/') {
        encoded.push('/');
    }
    encoded
}

/// Removes `.` and resolves `..` without touching the disk. Refuses to climb above the root.
pub fn normalize(path: &Path) -> Result<PathBuf, ApiError> {
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            Component::Prefix(_) | Component::RootDir => out.push(c.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    return Err(ApiError::bad(format!("\"{}\" climbs above the root.", path.display())));
                }
            }
            Component::Normal(p) => out.push(p),
        }
    }
    Ok(out)
}

/// The path with symlinks resolved as far as it exists, so a link can't lead out of a folder.
fn real(path: &Path) -> PathBuf {
    let mut existing = path.to_path_buf();
    let mut rest = Vec::new();
    loop {
        if let Ok(canon) = dunce::canonicalize(&existing) {
            let mut out = canon;
            for part in rest.iter().rev() {
                out.push(part);
            }
            return out;
        }
        match (existing.file_name().map(|n| n.to_os_string()), existing.parent()) {
            (Some(name), Some(parent)) => {
                rest.push(name);
                existing = parent.to_path_buf();
            }
            _ => return path.to_path_buf(),
        }
    }
}

fn same_or_inside(path: &Path, root: &Path) -> bool {
    if cfg!(windows) {
        let p = path.to_string_lossy().to_lowercase().replace('/', "\\");
        let r = root.to_string_lossy().to_lowercase().replace('/', "\\");
        let r = r.trim_end_matches('\\');
        p == r || p.starts_with(&format!("{r}\\"))
    } else {
        path.starts_with(root)
    }
}

/// What a request may reach.
#[derive(Clone, Debug)]
pub struct Access {
    /// None: anywhere (the desktop app itself). Otherwise only inside these folders.
    pub roots: Option<Vec<PathBuf>>,
    pub write: bool,
    /// Where relative paths start.
    pub base: PathBuf,
}

impl Access {
    pub fn unrestricted(base: PathBuf) -> Self {
        Self { roots: None, write: true, base }
    }

    /// Resolves a client path. Relative paths start at `base`.
    pub fn resolve(&self, input: &str) -> Result<PathBuf, ApiError> {
        if input.trim().is_empty() {
            return Ok(self.base.clone());
        }
        let raw = from_input(input);
        let joined = if raw.is_absolute() { raw } else { self.base.join(raw) };
        let path = normalize(&joined)?;
        if let Some(roots) = &self.roots {
            let actual = real(&path);
            let inside = roots.iter().any(|root| {
                let root_real = dunce::canonicalize(root).unwrap_or_else(|_| root.clone());
                same_or_inside(&actual, &root_real)
            });
            if !inside {
                return Err(ApiError::forbidden(format!(
                    "{} is outside the folders this device shared. Ask the user to share it in Clanker on that device.",
                    path.display()
                )));
            }
        }
        Ok(path)
    }

    pub fn resolve_for_write(&self, input: &str) -> Result<PathBuf, ApiError> {
        if !self.write {
            return Err(ApiError::forbidden("This device only lets you read its files."));
        }
        let path = self.resolve(input)?;
        if let Some(roots) = &self.roots {
            if roots.iter().any(|r| normalize(r).map(|r| r == path).unwrap_or(false)) {
                return Err(ApiError::forbidden("Refusing to replace or remove a shared folder itself."));
            }
        }
        Ok(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_uris_become_paths() {
        if cfg!(windows) {
            assert_eq!(from_input("file:///C:/a%20b/c.txt"), PathBuf::from("C:/a b/c.txt"));
            assert_eq!(from_input("/C:/x"), PathBuf::from("C:/x"));
        } else {
            assert_eq!(from_input("file:///a%20b/c.txt"), PathBuf::from("/a b/c.txt"));
        }
    }

    #[test]
    fn uris_round_trip() {
        let p = if cfg!(windows) { PathBuf::from("C:/Users/x y/ä.txt") } else { PathBuf::from("/x y/ä.txt") };
        assert_eq!(from_input(&to_uri(&p, false)), p);
    }

    #[test]
    fn roots_are_enforced() {
        let tmp = std::env::temp_dir().join(format!("clanker-host-test-{}", crate::auth::random_hex(4)));
        std::fs::create_dir_all(tmp.join("shared")).unwrap();
        let access = Access { roots: Some(vec![tmp.join("shared")]), write: true, base: tmp.join("shared") };
        assert!(access.resolve("a.txt").is_ok());
        assert!(access.resolve("../outside.txt").is_err());
        assert!(access.resolve(&tmp.join("sharedish").to_string_lossy()).is_err());
        assert!(access.resolve_for_write(&tmp.join("shared").to_string_lossy()).is_err());
        std::fs::remove_dir_all(&tmp).unwrap();
    }
}

/// A path as the agent sees it: forward slashes on every OS, like the shared folders' paths.
pub fn display(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}
