//! File operations shared by the local API (the web build's `expo-file-system`) and the device API.
//! Semantics follow expo-file-system's File/Directory where the app relies on them.

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::{ApiError, ApiResult};

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Stat {
    pub exists: bool,
    pub dir: bool,
    pub size: u64,
    /// Milliseconds since the epoch.
    pub mtime: f64,
    pub ctime: f64,
}

fn millis(t: std::io::Result<std::time::SystemTime>) -> f64 {
    t.ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

pub fn stat(path: &Path) -> Stat {
    match std::fs::metadata(path) {
        Ok(m) => Stat {
            exists: true,
            dir: m.is_dir(),
            size: if m.is_dir() { 0 } else { m.len() },
            mtime: millis(m.modified()),
            ctime: millis(m.created()),
        },
        Err(_) => Stat::default(),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub dir: bool,
    pub size: u64,
    pub mtime: f64,
}

pub fn list(path: &Path) -> ApiResult<Vec<Entry>> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(path)? {
        let entry = entry?;
        let Ok(meta) = std::fs::metadata(entry.path()) else { continue };
        out.push(Entry {
            name: entry.file_name().to_string_lossy().into_owned(),
            dir: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
            mtime: millis(meta.modified()),
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

#[derive(Serialize)]
pub struct Walked {
    /// Relative to the folder walked, with forward slashes.
    pub path: String,
    pub size: u64,
    pub mtime: f64,
}

/// Every file under `root`, hidden ones too, in the order `list` would come across them, up to
/// `limit`: a chat's own workspace, in one request rather than one per folder. Folders that can't be
/// read are passed over, and a link back to a folder it's in isn't followed.
pub fn walk(root: &Path, limit: usize) -> ApiResult<Vec<Walked>> {
    fn visit(dir: &Path, prefix: &str, limit: usize, out: &mut Vec<Walked>) -> std::io::Result<()> {
        let mut entries: Vec<_> = std::fs::read_dir(dir)?.flatten().map(|e| (e.file_name().to_string_lossy().into_owned(), e)).collect();
        entries.sort_by(|a, b| a.0.cmp(&b.0));
        for (name, entry) in entries {
            if out.len() >= limit {
                break;
            }
            let path = entry.path();
            // The listing already has these on Windows, where asking again opens every file.
            let Ok(mut meta) = entry.metadata() else { continue };
            let link = meta.is_symlink();
            if link {
                let Ok(target) = std::fs::metadata(&path) else { continue };
                meta = target;
            }
            let rel = if prefix.is_empty() { name } else { format!("{prefix}/{name}") };
            if meta.is_dir() {
                let looped = link && match (std::fs::canonicalize(&path), std::fs::canonicalize(dir)) {
                    (Ok(target), Ok(here)) => here.starts_with(target),
                    _ => true,
                };
                if !looped {
                    let _ = visit(&path, &rel, limit, out);
                }
            } else {
                out.push(Walked { path: rel, size: meta.len(), mtime: millis(meta.modified()) });
            }
        }
        Ok(())
    }
    let mut out = Vec::new();
    visit(root, "", limit, &mut out)?;
    Ok(out)
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CreateOptions {
    pub intermediates: bool,
    pub overwrite: bool,
    pub idempotent: bool,
    /// Create a file rather than a folder.
    pub file: bool,
}

pub fn create(path: &Path, o: &CreateOptions) -> ApiResult<()> {
    let s = stat(path);
    if o.file {
        if s.exists && !o.overwrite {
            return Err(ApiError::new(axum::http::StatusCode::CONFLICT, format!("{} already exists.", path.display())));
        }
        if o.intermediates {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)?;
            }
        }
        std::fs::write(path, b"")?;
        return Ok(());
    }
    if s.exists {
        if o.overwrite {
            remove(path)?;
        } else if s.dir {
            // An existing folder is what was asked for. expo throws here without `idempotent`,
            // but every caller in the app checks `exists` first, so failing helps nobody.
            return Ok(());
        } else {
            return Err(ApiError::new(axum::http::StatusCode::CONFLICT, format!("{} is a file.", path.display())));
        }
    }
    if o.intermediates {
        std::fs::create_dir_all(path)?;
    } else {
        std::fs::create_dir(path)?;
    }
    Ok(())
}

pub fn remove(path: &Path) -> ApiResult<()> {
    let meta = std::fs::symlink_metadata(path)?;
    if meta.is_dir() {
        std::fs::remove_dir_all(path)?;
    } else {
        std::fs::remove_file(path)?;
    }
    Ok(())
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Relocate {
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub overwrite: bool,
    /// The destination is an existing folder to put the source in (expo's behaviour for a Directory
    /// destination), rather than the new path itself.
    #[serde(default)]
    pub into: bool,
}

/// Copies or moves `from` to `to` and returns where it ended up.
pub fn relocate(from: &Path, to: &Path, overwrite: bool, into: bool, keep_source: bool) -> ApiResult<PathBuf> {
    let src = stat(from);
    if !src.exists {
        return Err(ApiError::not_found(format!("No such file or folder: {}", from.display())));
    }
    let target = if into || (stat(to).dir && !src.dir) {
        let name = from.file_name().ok_or_else(|| ApiError::bad("Source has no name."))?;
        to.join(name)
    } else {
        to.to_path_buf()
    };
    if target == from {
        return Ok(target);
    }
    if stat(&target).exists {
        if !overwrite {
            return Err(ApiError::new(axum::http::StatusCode::CONFLICT, format!("{} already exists.", target.display())));
        }
        remove(&target)?;
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if keep_source {
        if src.dir {
            copy_dir(from, &target)?;
        } else {
            std::fs::copy(from, &target)?;
        }
    } else if std::fs::rename(from, &target).is_err() {
        // Across volumes: copy, then remove the original.
        if src.dir {
            copy_dir(from, &target)?;
        } else {
            std::fs::copy(from, &target)?;
        }
        remove(from)?;
    }
    Ok(target)
}

pub fn write(path: &Path, bytes: &[u8], append: bool) -> ApiResult<()> {
    if let Some(parent) = path.parent() {
        if !parent.exists() {
            return Err(ApiError::not_found(format!("Folder {} doesn't exist.", parent.display())));
        }
    }
    if append {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
        f.write_all(bytes)?;
    } else {
        // Write beside it, then rename, so a reader never sees half a file.
        let tmp = path.with_file_name(format!(
            ".{}.clanker-tmp-{}",
            path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            crate::auth::random_hex(4)
        ));
        std::fs::write(&tmp, bytes)?;
        if let Err(e) = std::fs::rename(&tmp, path) {
            let _ = std::fs::remove_file(&tmp);
            // Renaming over a file another program holds open fails on Windows; write in place.
            if path.exists() {
                std::fs::write(path, bytes)?;
            } else {
                return Err(e.into());
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn walks_a_folder_in_order_hidden_files_too_up_to_the_limit() {
        let dir = std::env::temp_dir().join(format!("clanker-walk-{}", crate::auth::random_hex(6)));
        std::fs::create_dir_all(dir.join("b/.deep")).unwrap();
        for (path, text) in [("a.txt", "12"), ("b/.deep/x", "1"), ("b/z.txt", ""), ("c.txt", "123")] {
            std::fs::write(dir.join(path), text).unwrap();
        }
        let all = walk(&dir, 100).unwrap();
        assert_eq!(all.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), ["a.txt", "b/.deep/x", "b/z.txt", "c.txt"]);
        assert_eq!(all[3].size, 3);
        // The same time a stat gives, since the two are compared to tell whether a file changed.
        assert_eq!(all[0].mtime, stat(&dir.join("a.txt")).mtime);
        assert_eq!(walk(&dir, 2).unwrap().len(), 2);
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(walk(&dir, 2).is_err());
    }
}
