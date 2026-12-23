//! Clanker for desktop: the app's web build in a native window, beside the device host.
//!
//! The host (desktop/host) starts first. The window then loads the web build with the host's address
//! and token injected before any page script runs (`window.__CLANKER_DESKTOP__`), and the web build
//! does everything native through the host's local API. The only Tauri commands the page uses are
//! the workbench's browsers (browser.rs), notifications (notify.rs) and updates (update.rs).
//!
//! The window's page is also what runs the chats, for itself and for the web version in browsers (see
//! desktop/host/src/link.rs). So the window is never closed while the app runs, only hidden, with
//! its page going on: when it's closed with "Minimize to tray" on, and at launch with "Background
//! only" (Settings → Desktop). The tray icon, or launching the app again, shows it.

#![cfg_attr(all(not(debug_assertions), target_os = "windows"), windows_subsystem = "windows")]

mod browser;
mod notify;
mod update;

use std::sync::Arc;

use clanker_host::{OnClose, StartIn};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{Manager, Runtime, WebviewUrl, WebviewWindowBuilder, WindowEvent};
// `.deep_link()`: claim a scheme on the two systems that let a running app do it, and take the links
// macOS hands to the app that's already open.
use tauri_plugin_deep_link::DeepLinkExt;

mod overlay;

/// "Hide Clanker while working": a real minimize, so the taskbar icon stays and one click brings
/// Clanker back (hiding to the tray made the app look closed).
#[tauri::command]
fn computer_minimize_main<R: Runtime>(app: tauri::AppHandle<R>) {
    if let Some(w) = app.get_window("main") {
        let _ = w.minimize();
    }
}

/// Brings Clanker's window back when the run ends.
#[tauri::command]
fn computer_show_main<R: Runtime>(app: tauri::AppHandle<R>) {
    show_main(&app);
}

struct HostHandle(Arc<clanker_host::Shared>);

/// Hands a link the operating system gave this app to whatever started it: a plugin's sign-in, whose
/// browser is coming back with the code (see `clanker_host::oauth`). A link nothing is waiting for —
/// a pairing link handed to the wrong app, or a redirect from a sign-in that has ended — is left
/// alone. The URL is never logged, since it carries a sign-in's code.
fn deliver_link<R: Runtime>(app: &tauri::AppHandle<R>, url: &str) {
    // A link can reach the app before its host has come up, and then there's nothing to hand it to.
    let Some(host) = app.try_state::<HostHandle>() else { return };
    let shared = host.0.clone();
    let url = url.to_string();
    tauri::async_runtime::spawn(async move {
        shared.oauth.deliver(&url).await;
    });
}

/// The link this second launch was asked to open. Windows and Linux start the program registered for
/// a scheme with the link as that process's only argument, and the single-instance plugin brings them
/// here; anything else in the list belongs to whoever typed the command, not to us.
fn link_arg(args: &[String]) -> Option<&str> {
    let [arg] = args.get(1..)? else { return None };
    clanker_host::oauth::is_link(arg).then(|| arg.as_str())
}

/// The URL schemes the deep-link plugin was configured with when this build was made. On macOS those
/// are the only links it can be handed back — that system decides which program opens a scheme when
/// the app is installed, and a running app can't change it — while Windows and Linux let the running
/// app point a scheme at itself. The plugin takes one set of schemes or a list of entries each with
/// its own, so both shapes are read.
#[cfg(any(target_os = "macos", test))]
fn configured_schemes(deep_link: Option<&serde_json::Value>) -> Vec<String> {
    let Some(desktop) = deep_link.and_then(|c| c.get("desktop")) else { return Vec::new() };
    let entries: Vec<&serde_json::Value> = match desktop {
        serde_json::Value::Array(list) => list.iter().collect(),
        serde_json::Value::Object(_) => vec![desktop],
        _ => return Vec::new(),
    };
    entries
        .iter()
        .filter_map(|e| e.get("schemes").and_then(|s| s.as_array()))
        .flatten()
        .filter_map(|s| s.as_str().map(str::to_string))
        .collect()
}

/// The schemes this build can answer a link on, read from its own configuration.
#[cfg(target_os = "macos")]
fn declared_schemes(app: &tauri::AppHandle) -> Vec<String> {
    configured_schemes(app.config().plugins.0.get("deep-link"))
}

/// How WebView2 runs. The first list is what Tauri passes on its own, which this replaces. The rest
/// keep a hidden window's page at full speed: Chromium otherwise holds its timers to one a second,
/// then one a minute, and replies, tools and sync run on them. Every webview of the app has to be
/// given the same ones, as they share a browser process.
///
/// Windows only: the other systems take no browser arguments, and ask for
/// [`BackgroundThrottlingPolicy::Disabled`] instead.
#[cfg(windows)]
pub const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,IntensiveWakeUpThrottling \
     --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

/// Brings the window up, from the tray, the taskbar or behind other windows.
pub fn show_main<R: Runtime>(app: &tauri::AppHandle<R>) {
    // Back in the Dock and the menu bar before the window comes up.
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    if let Some(page) = app.get_webview("main") {
        let _ = page.show();
    }
    if let Some(w) = app.get_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Leaves only the tray icon. The page is hidden as well as the window, so it stops drawing and
/// knows that it isn't seen (notifications and unread marks go by that); its scripts go on.
fn hide_main<R: Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(w) = app.get_window("main") {
        let _ = w.hide();
    }
    if let Some(page) = app.get_webview("main") {
        let _ = page.hide();
    }
    // No window, no Dock icon: the app is in the menu bar only until it's shown again.
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
}

/// Opens the web version in the default browser, already let in.
fn open_web(app: &tauri::AppHandle) {
    let shared = app.state::<HostHandle>().0.clone();
    if let Err(e) = clanker_host::web::open(&shared) {
        eprintln!("Couldn't open the web version: {}", e.message);
    }
}

/// Windows names come in capitals; "DESKTOP-ABC" reads better as is, "DANIS-PC" as "Danis-PC".
/// The Mac's names aren't written that way, so it isn't used there.
#[cfg(not(target_os = "macos"))]
fn readable_name(n: String) -> String {
    let lower = n.to_lowercase();
    let mut c = lower.chars();
    match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => n,
    }
}

/// The computer's name: Windows' COMPUTERNAME, or the shell's HOSTNAME. Both come in capitals, so
/// they're made readable. The Mac is the one system whose own name is written as its owner chose.
#[cfg(not(target_os = "macos"))]
fn computer_name() -> String {
    if let Ok(name) = std::env::var("COMPUTERNAME") {
        return readable_name(name);
    }
    std::env::var("HOSTNAME").map(readable_name).unwrap_or_else(|_| "This computer".into())
}

/// The computer's name: the Mac's name from System Settings, or the shell's HOSTNAME if that isn't
/// set. Both are used as they are, since they're already written the way the owner chose.
#[cfg(target_os = "macos")]
fn computer_name() -> String {
    if let Some(name) = macos_computer_name() {
        return name;
    }
    std::env::var("HOSTNAME").unwrap_or_else(|_| "This computer".into())
}

/// The Mac's name as System Settings shows it ("Danis's MacBook Pro"), without the newline `scutil`
/// prints. None when it isn't set, so the hostname is used instead. `scutil` is in /usr/sbin, which
/// isn't on the PATH of an app started from the Dock or Finder.
#[cfg(target_os = "macos")]
fn macos_computer_name() -> Option<String> {
    let out = std::process::Command::new("/usr/sbin/scutil").args(["--get", "ComputerName"]).output().ok()?;
    let name = String::from_utf8(out.stdout).ok()?;
    let name = name.trim();
    if out.status.success() && !name.is_empty() {
        Some(name.to_string())
    } else {
        None
    }
}

/// Removes the bundles the update installer leaves beside the running app: it stages the new one as
/// "<name>.new-<something>" and renames the old one to "<name>.old-<something>". A `.new-` left
/// behind means the updater was killed between staging and the swap. Nothing to do when the app
/// isn't running from a bundle (a development build runs desktop/target/debug).
#[cfg(target_os = "macos")]
fn remove_old_bundles() {
    // <...>/Clanker.app/Contents/MacOS/Clanker: three folders up from the binary is the bundle.
    let exe = match std::env::current_exe() {
        Ok(exe) => exe,
        Err(_) => return,
    };
    let bundle = match exe.parent().and_then(|p| p.parent()).and_then(|p| p.parent()) {
        Some(bundle) if bundle.extension().is_some_and(|e| e == "app") => bundle,
        _ => return,
    };
    let (Some(folder), Some(name)) = (bundle.parent(), bundle.file_name().and_then(|n| n.to_str())) else {
        return;
    };
    let old_prefix = format!("{name}.old-");
    let new_prefix = format!("{name}.new-");
    let entries = match std::fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        // Only the folders the installer made: a file that happens to be named like one isn't
        // ours to remove. `is_dir` follows symlinks, so a `.old-<pid>` link left when Clanker was
        // launched through a symlink counts as one; removing it deletes the link, not its target.
        let file_name = entry.file_name();
        let file_name = file_name.to_string_lossy();
        let ours = file_name.starts_with(&old_prefix) || file_name.starts_with(&new_prefix);
        if ours && entry.path().is_dir() {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// Where the web version's pages come from: the build inside the app, or the dev server.
fn web_source(app: &tauri::App) -> clanker_host::web::Source {
    if let (true, Some(url)) = (tauri::is_dev(), &app.config().build.dev_url) {
        return clanker_host::web::Source::Url(url.to_string());
    }
    let resolver = app.asset_resolver();
    clanker_host::web::Source::Assets(Arc::new(move |path| resolver.get(path.to_string()).map(|a| (a.bytes, a.mime_type))))
}

/// What the window and tray icon are called, so a development build can be told from the installed app.
const APP_NAME: &str = if cfg!(debug_assertions) { "Clanker Dev" } else { "Clanker" };

fn main() {
    let mut context = tauri::generate_context!();
    let installed_id = context.config().identifier.clone();
    // Development builds are an app of their own, so they run beside the installed one. The identifier
    // names the single-instance lock (shared, launching one would only show the other) and the WebView2
    // profile (shared, both would run in one browser process).
    if cfg!(debug_assertions) {
        context.config_mut().identifier = format!("{installed_id}.dev");
    }

    let builder = tauri::Builder::default()
        // A second launch shows the first: two hosts would fight over the port and state. It's also
        // how the browser hands a sign-in back on Windows and Linux, as the link arrives here.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(url) = link_arg(&args) {
                deliver_link(app, url);
            }
            show_main(app);
        }));
    // macOS notifications go through the notification plugin (notify.rs).
    #[cfg(target_os = "macos")]
    let builder = builder.plugin(tauri_plugin_notification::init());
    // The app's URL schemes. Registered on every system, though only macOS hands links to it as
    // events; on Windows and Linux a link starts a new process, which the callback above reads.
    let builder = builder.plugin(tauri_plugin_deep_link::init());
    builder
        .manage(browser::Browsers::default())
        .manage(overlay::Orb::default())
        .invoke_handler(tauri::generate_handler![
            browser::browser_open,
            browser::browser_place,
            browser::browser_navigate,
            browser::browser_action,
            browser::browser_state,
            browser::browser_close,
            browser::browser_keep,
            browser::browser_hide_all,
            browser::browser_eval,
            browser::browser_cdp,
            notify::notify,
            update::install_update,
            overlay::overlay_show,
            overlay::overlay_move,
            overlay::overlay_hide,
            overlay::orb_show,
            overlay::orb_hide,
            overlay::orb_layout,
            overlay::orb_drag,
            overlay::orb_ready,
            computer_show_main,
            computer_minimize_main,
        ])
        .setup(move |app| {
            // macOS gives Cmd+C/V/X/A/Z and Cmd+Q to a window only through the app menu; a WKWebView
            // with no menu never sees them. Tauri sets this menu by default on macOS, and setting it
            // here keeps it whatever the builder's defaults become. A menu that can't be made
            // shouldn't keep Clanker from starting, so it fails quietly.
            #[cfg(target_os = "macos")]
            if let Ok(menu) = Menu::default(app.handle()) {
                let _ = app.set_menu(menu);
            }
            // Whatever the update installer left from replacing Clanker last time.
            #[cfg(target_os = "macos")]
            remove_old_bundles();
            // macOS: clicks on a banner bring Clanker back and open its chat. Before any banner can
            // be shown, since the plugin only reports clicks for banners shown while a listener is
            // registered.
            #[cfg(target_os = "macos")]
            notify::register_actions(app.handle());

            let base = app.path().app_data_dir()?;
            let cache = app.path().app_cache_dir()?;
            // Development builds keep their own data, so they never touch a release install's chats. It's in
            // a folder inside the installed app's, from when both had the same identifier.
            let (data_dir, cache_dir, service) = if cfg!(debug_assertions) {
                let dev = |dir: std::path::PathBuf| dir.with_file_name(&installed_id).join("dev");
                (dev(base), dev(cache), "Clanker Dev")
            } else {
                (base, cache, "Clanker")
            };

            let host = tauri::async_runtime::block_on(clanker_host::start(clanker_host::HostOptions {
                data_dir: data_dir.clone(),
                cache_dir: cache_dir.clone(),
                default_name: computer_name(),
                secret_service: service.into(),
                local_port: 0,
                local_token: None,
            }))
            .map_err(|e| format!("Couldn't start Clanker's host: {e}"))?;
            tauri::async_runtime::block_on(clanker_host::web::start(&host.shared, web_source(app)));

            let (device_id, name, start_in) = tauri::async_runtime::block_on(async {
                let st = host.shared.state.read().await;
                (st.device_id.clone(), st.name.clone(), st.start_in)
            });
            let home = std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap_or_default();
            let config = serde_json::json!({
                "port": host.local_port(),
                "syncPort": host.shared.sync_port,
                "computerPort": host.shared.computer_port,
                "proxyPort": host.shared.proxy_port,
                "devicesPort": host.shared.devices_port,
                "token": host.local_token(),
                "readToken": host.read_token(),
                "dataDir": data_dir.to_string_lossy(),
                "cacheDir": cache_dir.to_string_lossy(),
                "deviceId": device_id,
                "name": name,
                "os": std::env::consts::OS,
                "version": app.package_info().version.to_string(),
                "shell": clanker_host::exec::shell_name(),
                "home": home,
                "variant": if cfg!(debug_assertions) { "dev" } else { "release" },
            });
            let script = format!("window.__CLANKER_DESKTOP__ = Object.freeze({config});");
            app.manage(HostHandle(host.shared.clone()));
            // How the browser finds this app again when a sign-in comes back. Windows and Linux keep a
            // per-user record of which program opens a scheme, so the app that starts a sign-in claims
            // it for itself — and keeps it, since nothing hands it back: whichever of Clanker and
            // Clanker Dev signed in last is the one the browser returns to after that. macOS settles
            // that when the app is installed, so a sign-in there comes back only on a scheme the build
            // declares, and says so instead of opening a browser it could never hear back from.
            {
                let linker = app.handle().clone();
                host.shared.oauth.set_register(Arc::new(move |scheme: &str| {
                    #[cfg(target_os = "macos")]
                    let claimed = if declared_schemes(&linker).iter().any(|s| s == scheme) {
                        Ok(())
                    } else {
                        Err(format!(
                            "This Clanker build can't take a {scheme}:// sign-in back; it has to be built with that scheme."
                        ))
                    };
                    #[cfg(not(target_os = "macos"))]
                    let claimed = linker
                        .deep_link()
                        .register(scheme)
                        .map_err(|e| format!("Clanker couldn't take the {scheme}:// scheme for this sign-in: {e}"));
                    claimed
                }));
            }
            // macOS hands a link to the app that is already running, as an event; on the other two it
            // starts a second process, whose arguments the single-instance callback reads above.
            #[cfg(target_os = "macos")]
            {
                let opener = app.handle().clone();
                app.deep_link().on_open_url(move |event| {
                    for url in event.urls() {
                        if clanker_host::oauth::is_link(url.as_str()) {
                            deliver_link(&opener, url.as_str());
                        }
                    }
                    show_main(&opener);
                });
            }
            app.manage(overlay::OverlayScript(script.clone()));
            notify::register(&data_dir);

            let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title(APP_NAME)
                .inner_size(1280.0, 840.0)
                .min_inner_size(420.0, 560.0)
                .initialization_script(&script)
                // A hidden window's page keeps running at full speed. macOS 14+; 13 ignores it.
                .background_throttling(BackgroundThrottlingPolicy::Disabled);
            // Browser arguments are WebView2's alone.
            #[cfg(windows)]
            let builder = builder.additional_browser_args(BROWSER_ARGS);
            let window = builder
                // Files dropped on the window reach the page as HTML5 drops (the composer takes them);
                // Tauri's own handler would swallow them on Windows.
                .disable_drag_drop_handler()
                .visible(start_in == StartIn::Window)
                .build()?;
            if start_in == StartIn::Background {
                hide_main(app.handle());
            }

            let handle = app.handle().clone();
            window.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    let shared = handle.state::<HostHandle>().0.clone();
                    let on_close = tauri::async_runtime::block_on(async { shared.state.read().await.on_close() });
                    if on_close == OnClose::Minimize {
                        api.prevent_close();
                        hide_main(&handle);
                    }
                }
            });

            let open = MenuItem::with_id(app, "open", "Open Clanker", true, None::<&str>)?;
            let web = MenuItem::with_id(app, "web", "Open in browser", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &web, &quit])?;
            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().cloned().ok_or("no icon")?)
                .tooltip(APP_NAME)
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main(app),
                    "web" => open_web(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;
            Ok(())
        })
        .build(context)
        .expect("error while starting Clanker")
        .run(|app, event| {
            // The workbench's terminals end with the app rather than lingering without a window.
            if let tauri::RunEvent::Exit = event {
                if let Some(host) = app.try_state::<HostHandle>() {
                    host.0.terminals.close_all();
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::{configured_schemes, link_arg};
    use serde_json::json;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|a| a.to_string()).collect()
    }

    #[test]
    fn a_launch_carries_its_link_and_nothing_else() {
        assert_eq!(
            link_arg(&args(&[r"C:\Program Files\Clanker\Clanker.exe", "clanker://oauth/spotify?state=1&code=2"])),
            Some("clanker://oauth/spotify?state=1&code=2")
        );
        assert_eq!(
            link_arg(&args(&["clanker-desktop", "com.googleusercontent.apps.123-abc:/oauth2redirect?code=2"])),
            Some("com.googleusercontent.apps.123-abc:/oauth2redirect?code=2")
        );
        assert_eq!(link_arg(&args(&["clanker-desktop"])), None, "an ordinary launch");
        assert_eq!(link_arg(&args(&[])), None, "no arguments at all");
        assert_eq!(link_arg(&args(&["clanker-desktop", "--flag"])), None, "a flag of the person's own");
        assert_eq!(link_arg(&args(&["clanker-desktop", "clanker://oauth/x?state=1", "extra"])), None, "not on its own");
        assert_eq!(link_arg(&args(&["clanker-desktop", "mailto:someone@example.com"])), None, "another app's scheme");
        assert_eq!(link_arg(&args(&["clanker-desktop", "https://example.com/x"])), None, "a web page");
        assert_eq!(link_arg(&args(&["clanker-desktop", r"C:\Users\Dani\notes.md"])), None, "a file opened in it");
    }

    #[test]
    fn the_schemes_a_build_declares_are_read_from_its_config() {
        let one = json!({ "desktop": { "schemes": ["clanker", "com.googleusercontent.apps.1-2"] } });
        assert_eq!(configured_schemes(Some(&one)), vec!["clanker".to_string(), "com.googleusercontent.apps.1-2".to_string()]);
        let list = json!({ "desktop": [{ "schemes": ["clanker"] }, { "schemes": ["other"], "name": "x" }] });
        assert_eq!(configured_schemes(Some(&list)), vec!["clanker".to_string(), "other".to_string()]);
        assert_eq!(configured_schemes(None), Vec::<String>::new(), "a build with no deep links at all");
        assert_eq!(configured_schemes(Some(&json!({}))), Vec::<String>::new());
        assert_eq!(configured_schemes(Some(&json!({ "desktop": "clanker" }))), Vec::<String>::new(), "not shaped like the config");
        assert_eq!(configured_schemes(Some(&json!({ "desktop": { "schemes": "clanker" } }))), Vec::<String>::new());
    }
}
