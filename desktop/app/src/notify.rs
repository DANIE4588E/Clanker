//! Windows notifications for replies that finish, or stop to ask something, while the window isn't
//! in front (src/lib/notifications.ts decides when). Clicking one brings the window back and opens
//! the chat.
//!
//! An unpackaged app can only show toasts under an AppUserModelID that Windows knows. Rather than
//! rely on the installer's Start-menu shortcut, the app registers its ID under
//! HKCU\Software\Classes\AppUserModelId at launch, with the name and icon the toasts show. Development
//! builds use their own ID, so their toasts say "Clanker Dev".

use tauri::{AppHandle, Runtime, Webview};

type Result<T> = std::result::Result<T, String>;

#[cfg(windows)]
fn app_id() -> &'static str {
    if cfg!(debug_assertions) {
        "com.danie4588e.clanker.dev"
    } else {
        "com.danie4588e.clanker"
    }
}

/// Registers the app's notification identity. Failing only means toasts may not show.
#[cfg(windows)]
pub fn register(data_dir: &std::path::Path) {
    // Written at each launch, so a new icon replaces the old one.
    let icon = data_dir.join("notification-icon.png");
    let _ = std::fs::write(&icon, include_bytes!("../icons/128x128@2x.png"));
    let name = if cfg!(debug_assertions) { "Clanker Dev" } else { "Clanker" };
    let key = format!(r"Software\Classes\AppUserModelId\{}", app_id());
    if let Ok(key) = windows_registry::CURRENT_USER.create(key) {
        let _ = key.set_string("DisplayName", name);
        let _ = key.set_string("IconUri", icon.to_string_lossy().as_ref());
    }
}

#[cfg(not(windows))]
pub fn register(_data_dir: &std::path::Path) {}

/// Shows a notification for a chat. Only the app's own page may call it.
#[tauri::command]
pub async fn notify<R: Runtime>(app: AppHandle<R>, webview: Webview<R>, title: String, body: String, chat_id: String) -> Result<()> {
    if webview.label() != "main" {
        return Err("Not allowed.".into());
    }
    show(app, title, body, chat_id).await
}

#[cfg(windows)]
async fn show<R: Runtime>(app: AppHandle<R>, title: String, body: String, chat_id: String) -> Result<()> {
    use tauri::Manager;
    use tauri_winrt_notification::Toast;

    tauri::async_runtime::spawn_blocking(move || {
        Toast::new(app_id())
            .title(&title)
            .text1(&body)
            .on_activated(move |_| {
                let app = app.clone();
                let chat_id = chat_id.clone();
                // Window calls belong on the main thread; the toast calls back on a WinRT one.
                let _ = app.clone().run_on_main_thread(move || {
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.unminimize();
                        let _ = w.show();
                        let _ = w.set_focus();
                        let id = serde_json::to_string(&chat_id).unwrap_or_else(|_| "\"\"".into());
                        let _ = w.eval(format!("window.__clankerOpenChat && window.__clankerOpenChat({id});"));
                    }
                });
                Ok(())
            })
            .show()
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(not(windows))]
async fn show<R: Runtime>(_app: AppHandle<R>, _title: String, _body: String, _chat_id: String) -> Result<()> {
    Err("Notifications aren't available on this system yet.".into())
}
