//! Clears out what commands leave in Clanker's temp folder.
//!
//! Commands agents run get `shell-tmp` in the cache folder as their TEMP, and nothing else ever
//! empties it: browser profiles and build output left there reached tens of GB within a week.

use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime};

/// Something goes once nothing in it has been touched for this long.
const KEEP: Duration = Duration::from_secs(24 * 60 * 60);
/// The first pass waits until the app has settled after launch.
const FIRST: Duration = Duration::from_secs(60);
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);
/// What a thing is renamed to before it's deleted.
const DOOMED: &str = ".clanker-deleting-";

/// Sweeps the temp folder shortly after launch, then every few hours, off the async threads.
pub fn start(cache_dir: &Path) {
    let dir = cache_dir.join("shell-tmp");
    tokio::spawn(async move {
        tokio::time::sleep(FIRST).await;
        loop {
            let dir = dir.clone();
            let _ = tokio::task::spawn_blocking(move || {
                if let Some(before) = SystemTime::now().checked_sub(KEEP) {
                    sweep(&dir, before);
                }
            })
            .await;
            tokio::time::sleep(EVERY).await;
        }
    });
}

/// Deletes each thing in `dir` that nothing has touched since `before`. The folder itself stays.
fn sweep(dir: &Path, before: SystemTime) {
    // Only ever a real folder: were it a link, what it points at isn't ours to empty.
    if !fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir()) {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        // Left by a pass that was cut short.
        if entry.file_name().to_string_lossy().starts_with(DOOMED) {
            remove(&path);
            continue;
        }
        if touched_since(&path, before) {
            continue;
        }
        // Windows won't rename a folder with a file open in it, so one still in use is left whole
        // rather than half deleted.
        let doomed = dir.join(format!("{DOOMED}{}", crate::auth::random_hex(8)));
        if fs::rename(&path, &doomed).is_ok() {
            remove(&doomed);
        }
    }
}

/// Whether `path`, or anything in it, was created or changed since `before`. Copied and unpacked
/// files keep their old change time, so when they were created counts too. Links aren't followed,
/// and what can't be read counts as touched.
fn touched_since(path: &Path, before: SystemTime) -> bool {
    let mut left = vec![path.to_path_buf()];
    while let Some(path) = left.pop() {
        let Ok(meta) = fs::symlink_metadata(&path) else { return true };
        let Ok(modified) = meta.modified() else { return true };
        if modified >= before || meta.created().is_ok_and(|c| c >= before) {
            return true;
        }
        if meta.is_dir() {
            let Ok(entries) = fs::read_dir(&path) else { return true };
            for entry in entries {
                let Ok(entry) = entry else { return true };
                left.push(entry.path());
            }
        }
    }
    false
}

/// Deletes a file, a folder with everything in it, or a link (never what it points at).
fn remove(path: &Path) {
    let Ok(meta) = fs::symlink_metadata(path) else { return };
    let _ = if meta.is_dir() {
        fs::remove_dir_all(path)
    } else {
        // A link to a folder is removed as a folder on Windows.
        fs::remove_file(path).or_else(|_| fs::remove_dir(path))
    };
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("clanker-scratch-{}", crate::auth::random_hex(6)));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn put(path: PathBuf) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "x").unwrap();
    }

    #[test]
    fn deletes_what_is_old_and_keeps_what_is_new() {
        let dir = temp();
        put(dir.join("profile/Default/Cache/data"));
        put(dir.join("script.js"));
        put(dir.join(".clanker-deleting-left/file"));

        // Everything was just made: only what an earlier pass had begun to delete goes.
        sweep(&dir, SystemTime::now() - Duration::from_secs(60));
        assert!(dir.join("profile/Default/Cache/data").exists());
        assert!(dir.join("script.js").exists());
        assert!(!dir.join(".clanker-deleting-left").exists());

        sweep(&dir, SystemTime::now() + Duration::from_secs(60));
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        assert!(dir.exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_new_file_deep_inside_keeps_the_whole_folder() {
        let dir = temp();
        put(dir.join("profile/a/old"));
        std::thread::sleep(Duration::from_millis(300));
        let before = SystemTime::now();
        std::thread::sleep(Duration::from_millis(300));
        fs::write(dir.join("profile/a/old"), "changed").unwrap();
        assert!(touched_since(&dir.join("profile"), before));
        sweep(&dir, before);
        assert!(dir.join("profile/a/old").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_folder_in_use_is_left_whole_and_a_junction_only_loses_the_link() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = temp();
        let outside = temp();
        put(outside.join("keep.txt"));
        put(dir.join("busy/open.txt"));
        put(dir.join("busy/other.txt"));
        put(dir.join("nested/file"));
        for link in [dir.join("link"), dir.join("nested").join("link")] {
            let made = std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(&link).arg(&outside).output().unwrap();
            assert!(made.status.success());
        }
        // Shared the way programs usually open files: for reading and writing, not deleting.
        let open = fs::OpenOptions::new().read(true).share_mode(3).open(dir.join("busy/open.txt")).unwrap();
        let later = SystemTime::now() + Duration::from_secs(60);
        sweep(&dir, later);
        assert!(dir.join("busy/open.txt").exists() && dir.join("busy/other.txt").exists());
        assert!(!dir.join("link").exists() && !dir.join("nested").exists());
        assert!(outside.join("keep.txt").exists());

        drop(open);
        sweep(&dir, later);
        assert!(!dir.join("busy").exists());
        fs::remove_dir_all(dir).unwrap();
        fs::remove_dir_all(outside).unwrap();
    }
}
