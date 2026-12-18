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
use tauri::{Manager, Runtime, WebviewUrl, WebviewWindowBuilder, WindowEvent};

mod overlay;

/// Lets the page hide Clanker's own window while a computer run works on the screen.
#[tauri::command]
fn computer_hide_main<R: Runtime>(app: tauri::AppHandle<R>) {
    hide_main(&app);
}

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

/// How WebView2 runs. The first list is what Tauri passes on its own, which this replaces. The rest
/// keep a hidden window's page at full speed: Chromium otherwise holds its timers to one a second,
/// then one a minute, and replies, tools and sync run on them. Every webview of the app has to be
/// given the same ones, as they share a browser process.
pub const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,IntensiveWakeUpThrottling \
     --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

/// Brings the window up, from the tray, the taskbar or behind other windows.
pub fn show_main<R: Runtime>(app: &tauri::AppHandle<R>) {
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
}

/// Opens the web version in the default browser, already let in.
fn open_web(app: &tauri::AppHandle) {
    let shared = app.state::<HostHandle>().0.clone();
    if let Err(e) = clanker_host::web::open(&shared) {
        eprintln!("Couldn't open the web version: {}", e.message);
    }
}

fn computer_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .map(|n| {
            // Windows names come in capitals; "DESKTOP-ABC" reads better as is, "DANIS-PC" as "Danis-PC".
            let lower = n.to_lowercase();
            let mut c = lower.chars();
            match c.next() {
                Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
                None => n,
            }
        })
        .unwrap_or_else(|_| "This computer".into())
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

    tauri::Builder::default()
        // A second launch shows the first: two hosts would fight over the port and state.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .manage(browser::Browsers::default())
        .invoke_handler(tauri::generate_handler![
            browser::browser_open,
            browser::browser_place,
            browser::browser_navigate,
            browser::browser_action,
            browser::browser_state,
            browser::browser_close,
            browser::browser_keep,
            browser::browser_hide_all,
            notify::notify,
            update::install_update,
            overlay::overlay_show,
            overlay::overlay_move,
            overlay::overlay_hide,
            computer_hide_main,
            computer_show_main,
            computer_minimize_main,
        ])
        .setup(move |app| {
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
            app.manage(overlay::OverlayScript(script.clone()));
            notify::register(&data_dir);

            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title(APP_NAME)
                .inner_size(1280.0, 840.0)
                .min_inner_size(420.0, 560.0)
                .initialization_script(&script)
                .additional_browser_args(BROWSER_ARGS)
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
