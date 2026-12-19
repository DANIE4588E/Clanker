//! Installs a new version of the app. The page finds and downloads the installer
//! (src/lib/updates.ts); this checks it, gives it to the platform's installer and quits, so that it
//! can replace the running app. On Windows the NSIS installer opens the new version when it's done.
//! On macOS the release's `.app.tar.gz` replaces the running Clanker.app and the new copy opens
//! itself.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use sha2::{Digest, Sha256};
use tauri::{AppHandle, Runtime, Webview};

/// Whether the file is the one GitHub lists for the release, going by its SHA-256 in hex.
fn matches(path: &Path, sha256: &str) -> std::io::Result<bool> {
    let mut hash = Sha256::new();
    std::io::copy(&mut std::fs::File::open(path)?, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()).eq_ignore_ascii_case(sha256))
}

/// The app bundle a running executable belongs to: `<...>/Clanker.app/Contents/MacOS/Clanker` is in
/// `Clanker.app`. None for a binary outside a bundle, such as a development build in
/// `desktop/target/debug`.
#[cfg(any(target_os = "macos", test))]
fn bundle_of(exe: &Path) -> Option<&Path> {
    // Contents/MacOS/<binary>: three folders up from the binary is the bundle.
    let bundle = exe.parent()?.parent()?.parent()?;
    bundle.extension().is_some_and(|e| e == "app").then_some(bundle)
}

/// The names the update gives the apps beside the running bundle. The current bundle is renamed to
/// `old` and the new one is staged as `staging` before it takes the bundle's place. Both add a
/// suffix to the bundle's own name, so `remove_old_bundles()` in main.rs finds `old` at the next
/// launch and removes it.
#[cfg(any(target_os = "macos", test))]
fn old_and_staging(bundle: &Path, pid: u32) -> (PathBuf, PathBuf) {
    let beside = |suffix: &str| {
        let mut name = bundle.as_os_str().to_os_string();
        name.push(suffix);
        PathBuf::from(name)
    };
    (beside(&format!(".old-{pid}")), beside(&format!(".new-{pid}")))
}

/// Whether an update is being installed: a second call while the first is staging or swapping
/// would fight it over the same names beside the running bundle.
static INSTALLING: AtomicBool = AtomicBool::new(false);

/// Holds `INSTALLING` for one install. Dropping it on an error return (a download that doesn't
/// match, a failed install) clears the flag so the user can try again. A successful install calls
/// [`Installing::keep`], since the app is quitting and the flag must stay set until it has.
struct Installing;

impl Installing {
    /// Claims the flag, or reports the install already under way.
    fn take() -> Result<Self, String> {
        if INSTALLING.swap(true, Ordering::SeqCst) {
            return Err("An update is already being installed.".into());
        }
        Ok(Installing)
    }

    /// Leaves the flag set: the install succeeded and the app is exiting.
    fn keep(self) {
        std::mem::forget(self);
    }
}

impl Drop for Installing {
    fn drop(&mut self) {
        INSTALLING.store(false, Ordering::SeqCst);
    }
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
    // Taken only after those two checks, so a call they reject doesn't block the real one.
    let installing = Installing::take()?;
    let path = clanker_host::paths::from_input(&path);
    if !matches(&path, &sha256).map_err(|e| format!("Couldn't read the download: {e}"))? {
        let _ = std::fs::remove_file(&path);
        return Err("The download doesn't match the release on GitHub, so it won't be installed.".into());
    }
    let result = install_platform(app, path).await;
    if result.is_ok() {
        // `app.exit(0)` can return before the process is gone (on Windows), so the flag stays set.
        installing.keep();
    }
    result
}

/// Installs the checked download on Windows: Tauri's NSIS installer, which shows only a progress
/// bar, reopens the app after, and leaves shortcuts be.
#[cfg(windows)]
async fn install_platform<R: Runtime>(app: AppHandle<R>, path: PathBuf) -> Result<(), String> {
    std::process::Command::new(&path)
        .args(["/P", "/R", "/UPDATE"])
        .spawn()
        .map_err(|e| format!("Couldn't start the installer: {e}"))?;
    app.exit(0);
    Ok(())
}

/// What to tell the user when Clanker runs from the read-only quarantine copy macOS makes for an
/// app opened from where it was downloaded
/// (`/private/var/folders/.../AppTranslocation/<UUID>/d/Clanker.app`): the update can't replace
/// it there, and staging it beside it fails with a bare OS error.
#[cfg(target_os = "macos")]
const QUARANTINED: &str =
    "Clanker is running from a read-only quarantine copy. Move it to Applications, then open it from there and update again.";

/// Whether the app bundle is macOS's App Translocation copy, which a downloaded app runs from
/// (read-only) when opened where it was downloaded instead of from Applications.
#[cfg(target_os = "macos")]
fn is_quarantined(bundle: &Path) -> bool {
    bundle.to_string_lossy().contains("/AppTranslocation/")
}

/// Installs the checked download on macOS. The caller has verified the download's SHA-256; the
/// release asset is `Clanker_<version>_<arch>.app.tar.gz`, holding `Clanker.app/` at its top level
/// (packed by `scripts/desktop.mjs`). It replaces the running bundle in place and starts the new
/// copy once this process has quit.
#[cfg(target_os = "macos")]
async fn install_platform<R: Runtime>(app: AppHandle<R>, path: PathBuf) -> Result<(), String> {
    let pid = std::process::id();
    // Unpack in a folder of this run's own, so a failed attempt leaves nothing of the update behind.
    let tmpdir = std::env::temp_dir().join(format!("clanker-update-{pid}"));
    // A folder left by an earlier process with this pid (pids are reused) could hold a stale
    // Clanker.app that passes the check below, so start from nothing.
    let _ = std::fs::remove_dir_all(&tmpdir);
    if let Err(e) = std::fs::create_dir_all(&tmpdir) {
        return Err(format!("Couldn't make room to unpack the update: {e}"));
    }

    // The system tar (bsdtar) keeps symlinks and permissions as the app was packed.
    match std::process::Command::new("/usr/bin/tar").arg("-xzf").arg(&path).arg("-C").arg(&tmpdir).output() {
        Ok(out) if out.status.success() => {}
        Ok(out) => {
            let _ = std::fs::remove_dir_all(&tmpdir);
            let stderr = String::from_utf8_lossy(&out.stderr);
            let stderr = stderr.trim();
            return Err(if stderr.is_empty() {
                format!("Couldn't unpack the update: tar exited with {}.", out.status)
            } else {
                format!("Couldn't unpack the update: {stderr}")
            });
        }
        Err(e) => {
            let _ = std::fs::remove_dir_all(&tmpdir);
            return Err(format!("Couldn't unpack the update: {e}"));
        }
    }
    // Anything but a real Clanker app is not something to put in its place.
    let new_app = tmpdir.join("Clanker.app");
    if !new_app.join("Contents/Info.plist").is_file() {
        let _ = std::fs::remove_dir_all(&tmpdir);
        return Err("The update doesn't contain a Clanker app.".into());
    }

    // <...>/Clanker.app/Contents/MacOS/Clanker: three folders up from the binary is the bundle.
    let exe = match std::env::current_exe() {
        Ok(exe) => exe,
        Err(e) => {
            let _ = std::fs::remove_dir_all(&tmpdir);
            return Err(format!("Couldn't tell where Clanker is running from: {e}"));
        }
    };
    // Resolve a symlink to the app, so the update replaces the real bundle instead of the link.
    let exe = std::fs::canonicalize(&exe).unwrap_or(exe);
    let Some(bundle) = bundle_of(&exe) else {
        let _ = std::fs::remove_dir_all(&tmpdir);
        return Err("Clanker isn't running from an app bundle, so it can't update itself.".into());
    };

    // Stage the new app beside the current bundle, where the swap below is two renames in one
    // folder: atomic, and instant.
    let (old, staging) = old_and_staging(bundle, pid);
    if let Err(why) = stage_app(&new_app, &staging) {
        let _ = std::fs::remove_dir_all(&tmpdir);
        if is_quarantined(bundle) {
            return Err(QUARANTINED.into());
        }
        let hint = "Download the new version from GitHub if Clanker is in a read-only folder.";
        return Err(if why.ends_with('.') { format!("{why} {hint}") } else { format!("{why}. {hint}") });
    }

    // `old` carries this process's pid, so anything already there is from an earlier swap in this
    // same process (a retry after the relaunch failed), not the running bundle. Clear it so the
    // rename below doesn't fail with ENOTEMPTY.
    let _ = std::fs::remove_dir_all(&old);
    // Move the running app aside, then put the new one under its name. The old one stays beside it
    // until the next launch removes it (remove_old_bundles in main.rs): this process is still
    // running from it.
    if let Err(e) = std::fs::rename(bundle, &old) {
        let _ = std::fs::remove_dir_all(&staging);
        let _ = std::fs::remove_dir_all(&tmpdir);
        if is_quarantined(bundle) {
            return Err(QUARANTINED.into());
        }
        return Err(format!(
            "Couldn't replace the app at {}: {e}. Download the new version from GitHub if it's in a read-only folder.",
            bundle.display()
        ));
    }
    if let Err(e) = std::fs::rename(&staging, bundle) {
        // Put the old app back so Clanker keeps working and can try again later.
        let restored = std::fs::rename(&old, bundle);
        let _ = std::fs::remove_dir_all(&staging);
        let _ = std::fs::remove_dir_all(&tmpdir);
        return Err(match restored {
            Ok(()) => format!("Couldn't put the new version in place at {}: {e}", bundle.display()),
            Err(back) => format!(
                "Couldn't put the new version in place at {}: {e}, and couldn't move the old one back: {back}. Download the new version from GitHub and install it by hand.",
                bundle.display()
            ),
        });
    }

    // Start the new version once this one has quit, so the single-instance lock is free and the new
    // copy stays open instead of handing its launch to this one. The shell waits until this
    // process's pid is gone: exit is asynchronous, and a new copy started while this one still
    // lives is told to quit by the single-instance socket. `exec` then replaces the shell with
    // `open`. The bundle and pid are passed as $1 and $2 rather than pasted into the script, so
    // spaces and quotes in the path are safe.
    let relaunch = std::process::Command::new("/bin/sh")
        .args(["-c", "while kill -0 \"$2\" 2>/dev/null; do sleep 0.1; done; exec /usr/bin/open -n \"$1\"", "sh"])
        .arg(bundle)
        .arg(pid.to_string())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();
    let _ = std::fs::remove_dir_all(&tmpdir);
    if let Err(e) = relaunch {
        // The new version is in place; it only needs opening by hand.
        return Err(format!("Clanker was updated, but couldn't reopen itself: {e}. Open Clanker again to use the new version."));
    }
    app.exit(0);
    Ok(())
}

/// Moves the unpacked app to `staging` beside the running bundle, leaving nothing there if it
/// fails. A rename works within one disk; when the temp folder is on another volume (EXDEV),
/// `ditto` copies the app instead, keeping symlinks, permissions and signatures, as Finder would.
#[cfg(target_os = "macos")]
fn stage_app(new_app: &Path, staging: &Path) -> Result<(), String> {
    let why = match std::fs::rename(new_app, staging) {
        Ok(()) => return Ok(()),
        // EXDEV: an attempt to link across devices.
        Err(e) if e.raw_os_error() == Some(18) => {
            match std::process::Command::new("/usr/bin/ditto").arg(new_app).arg(staging).output() {
                Ok(out) if out.status.success() && staging.is_dir() => return Ok(()),
                Ok(out) => {
                    let stderr = String::from_utf8_lossy(&out.stderr);
                    let stderr = stderr.trim();
                    if stderr.is_empty() {
                        format!("Couldn't copy the update beside Clanker: ditto exited with {}.", out.status)
                    } else {
                        format!("Couldn't copy the update beside Clanker: {stderr}")
                    }
                }
                Err(e) => format!("Couldn't copy the update beside Clanker: {e}"),
            }
        }
        Err(e) => format!("Couldn't put the update beside Clanker: {e}"),
    };
    // Never leave a half-staged copy next to the app.
    let _ = std::fs::remove_dir_all(staging);
    Err(why)
}

/// Other systems have no installer here.
#[cfg(not(any(windows, target_os = "macos")))]
async fn install_platform<R: Runtime>(_app: AppHandle<R>, _path: PathBuf) -> Result<(), String> {
    Err("Updates aren't available on this system.".into())
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{bundle_of, matches, old_and_staging};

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

    #[test]
    fn the_bundle_is_the_app_three_folders_above_the_binary() {
        assert_eq!(
            bundle_of(Path::new("/Applications/Clanker.app/Contents/MacOS/Clanker")),
            Some(Path::new("/Applications/Clanker.app"))
        );
        // App folders often have spaces in their path.
        assert_eq!(
            bundle_of(Path::new("/Users/me/My Apps/Clanker.app/Contents/MacOS/Clanker")),
            Some(Path::new("/Users/me/My Apps/Clanker.app"))
        );
        // A development build runs from target/debug, not from a bundle.
        assert_eq!(bundle_of(Path::new("/work/desktop/target/debug/clanker-desktop")), None);
        // Nothing named .app three folders up.
        assert_eq!(bundle_of(Path::new("/Applications/Foo/Contents/MacOS/Clanker")), None);
        // Too few folders to have a bundle above the binary.
        assert_eq!(bundle_of(Path::new("Clanker")), None);
    }

    #[test]
    fn the_old_and_new_apps_sit_beside_the_bundle() {
        let (old, staging) = old_and_staging(Path::new("/Applications/Clanker.app"), 1234);
        assert_eq!(old.as_path(), Path::new("/Applications/Clanker.app.old-1234"));
        assert_eq!(staging.as_path(), Path::new("/Applications/Clanker.app.new-1234"));
        // Spaces and non-ASCII characters in the folder stay part of the full path.
        for folder in ["/Users/me/My Apps", "/Users/me/Äpps"] {
            let (old, staging) = old_and_staging(&Path::new(folder).join("Clanker.app"), 1234);
            assert_eq!(old.as_path(), Path::new(&format!("{folder}/Clanker.app.old-1234")));
            assert_eq!(staging.as_path(), Path::new(&format!("{folder}/Clanker.app.new-1234")));
        }
    }
}
