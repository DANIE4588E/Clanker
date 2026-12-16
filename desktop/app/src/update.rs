//! Installs a new version of the app. The page finds and downloads the installer
//! (src/lib/updates.ts); this checks it, starts it and quits, so that it can replace the running app.
//! The installer opens the new version when it's done.

use std::path::Path;

use sha2::{Digest, Sha256};
use tauri::{AppHandle, Runtime, Webview};

/// Whether the file is the one GitHub lists for the release, going by its SHA-256 in hex.
fn matches(path: &Path, sha256: &str) -> std::io::Result<bool> {
    let mut hash = Sha256::new();
    std::io::copy(&mut std::fs::File::open(path)?, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()).eq_ignore_ascii_case(sha256))
}

/// Runs a downloaded installer and quits. Only the app's own page may call it.
#[tauri::command]
pub async fn install_update<R: Runtime>(app: AppHandle<R>, webview: Webview<R>, path: String, sha256: String) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("Not allowed.".into());
    }
    if cfg!(debug_assertions) {
        // It would replace the installed app, not this one.
        return Err("Development builds don't update themselves.".into());
    }
    let path = clanker_host::paths::from_input(&path);
    if !matches(&path, &sha256).map_err(|e| format!("Couldn't read the download: {e}"))? {
        let _ = std::fs::remove_file(&path);
        return Err("The download doesn't match the release on GitHub, so it won't be installed.".into());
    }
    // Tauri's NSIS installer: only a progress bar, reopen the app after, and leave shortcuts be.
    std::process::Command::new(&path)
        .args(["/P", "/R", "/UPDATE"])
        .spawn()
        .map_err(|e| format!("Couldn't start the installer: {e}"))?;
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::matches;

    #[test]
    fn only_the_listed_file_matches() {
        let path = std::env::temp_dir().join(format!("clanker-update-test-{}", std::process::id()));
        std::fs::write(&path, b"abc").unwrap();
        let abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(matches(&path, abc).unwrap());
        assert!(matches(&path, &abc.to_uppercase()).unwrap());
        assert!(!matches(&path, "").unwrap());
        std::fs::write(&path, b"abd").unwrap();
        assert!(!matches(&path, abc).unwrap());
        std::fs::remove_file(&path).unwrap();
        assert!(matches(&path, abc).is_err());
    }
}
