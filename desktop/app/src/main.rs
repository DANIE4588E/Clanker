//! Clanker for desktop: the app's web build in a native window, beside the device host.
//!
//! The host (desktop/host) starts first. The window then loads the web build with the host's address
//! and token injected before any page script runs (`window.__CLANKER_DESKTOP__`), and the web build
//! does everything native through the host's local API. The only Tauri commands the page uses are
//! the workbench's browsers (browser.rs) and notifications (notify.rs).
//!
//! While other devices may use this one (Settings → Devices → "Let paired devices use this
//! computer"), closing the window hides it to the tray so the host keeps serving them.

#![cfg_attr(all(not(debug_assertions), target_os = "windows"), windows_subsystem = "windows")]

mod browser;
mod notify;

use std::sync::Arc;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

struct HostHandle(Arc<clanker_host::Shared>);

fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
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

fn main() {
    tauri::Builder::default()
        // A second launch focuses the first: two hosts would fight over the port and state.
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
        ])
        .setup(|app| {
            let base = app.path().app_data_dir()?;
            let cache = app.path().app_cache_dir()?;
            // Development builds keep their own data, so they never touch a release install's chats.
            let (data_dir, cache_dir, service) = if cfg!(debug_assertions) {
                (base.join("dev"), cache.join("dev"), "Clanker Dev")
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

            let (device_id, name) = tauri::async_runtime::block_on(async {
                let st = host.shared.state.read().await;
                (st.device_id.clone(), st.name.clone())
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
                "shell": clanker_host::exec::shell_name(),
                "home": home,
                "variant": if cfg!(debug_assertions) { "dev" } else { "release" },
            });
            let script = format!("window.__CLANKER_DESKTOP__ = Object.freeze({config});");
            app.manage(HostHandle(host.shared.clone()));
            notify::register(&data_dir);

            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Clanker")
                .inner_size(1280.0, 840.0)
                .min_inner_size(420.0, 560.0)
                .initialization_script(&script)
                .build()?;

            let handle = app.handle().clone();
            window.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    let shared = handle.state::<HostHandle>().0.clone();
                    let serving = tauri::async_runtime::block_on(async { shared.state.read().await.lan_enabled });
                    if serving {
                        api.prevent_close();
                        if let Some(w) = handle.get_webview_window("main") {
                            let _ = w.hide();
                        }
                    }
                }
            });

            let open = MenuItem::with_id(app, "open", "Open Clanker", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().cloned().ok_or("no icon")?)
                .tooltip("Clanker")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main(app),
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
        .build(tauri::generate_context!())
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
