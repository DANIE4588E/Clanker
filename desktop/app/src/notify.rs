//! Notifications for replies that finish, or stop to ask something, while the window isn't in front
//! (src/lib/notifications.ts decides when).
//!
//! On Windows they are toasts, and clicking one brings the window back and opens the chat the toast
//! was about. An unpackaged app can only show toasts under an AppUserModelID that Windows knows.
//! Rather than rely on the installer's Start-menu shortcut, the app registers its ID under
//! HKCU\Software\Classes\AppUserModelId at launch, with the name and icon the toasts show. Development
//! builds use their own ID, so their toasts say "Clanker Dev".
//!
//! On macOS the tauri-plugin-notification plugin shows them as banners, through notify-rust. Clicking
//! one brings Clanker back and opens the chat the banner was about, as on Windows: each banner
//! carries its chat id as an extra, and `register_actions` listens for the plugin's click reports.
//! The plugin only reports clicks while a listener is registered, so `register_actions` runs at
//! launch before any banner is shown; from then on it waits for the click on a thread of its own for
//! each banner, until the banner is clicked or dismissed. Desktop permission calls in the plugin
//! always answer Granted, so nothing is asked first; macOS shows banners once notifications are
//! allowed for Clanker in System Settings → Notifications.
//!
//! Other systems have no notifications yet.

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

/// macOS has nothing to register: the notification plugin attributes banners to Clanker itself.
#[cfg(target_os = "macos")]
pub fn register(_data_dir: &std::path::Path) {}

#[cfg(not(any(windows, target_os = "macos")))]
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
                    crate::show_main(&app);
                    if let Some(w) = app.get_webview("main") {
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

/// macOS: the notification plugin shows the banner. Its builder only prepares the notification and
/// hands the posting to a background task, so nothing blocks here. The chat id rides along as an
/// extra for `register_actions` to read back when the banner is clicked.
#[cfg(target_os = "macos")]
async fn show<R: Runtime>(app: AppHandle<R>, title: String, body: String, chat_id: String) -> Result<()> {
    use tauri_plugin_notification::NotificationExt;

    app.notification()
        .builder()
        .title(title)
        .body(body)
        .extra("chatId", chat_id)
        .show()
        .map_err(|e| e.to_string())
}

/// macOS: makes a click on a banner bring Clanker back and open the chat it was about. Call once at
/// launch, before any notification is shown: the plugin reports clicks only for notifications shown
/// while a listener is registered.
#[cfg(target_os = "macos")]
pub fn register_actions<R: Runtime>(app: &AppHandle<R>) {
    use tauri::Manager;
    use tauri_plugin_notification::NotificationExt;

    let handle = app.clone();
    // The plugin calls back on the thread it waits on for the click; window calls belong on the main
    // thread.
    let _ = app.notification().on_action(move |performed| {
        if performed.action_id() != "tap" {
            return;
        }
        let Some(chat_id) = performed
            .notification()
            .and_then(|n| n.extra().get("chatId"))
            .and_then(|v| v.as_str())
            .map(str::to_owned)
        else {
            return;
        };
        let app = handle.clone();
        let _ = app.clone().run_on_main_thread(move || {
            crate::show_main(&app);
            if let Some(w) = app.get_webview("main") {
                let id = serde_json::to_string(&chat_id).unwrap_or_else(|_| "\"\"".into());
                let _ = w.eval(format!("window.__clankerOpenChat && window.__clankerOpenChat({id});"));
            }
        });
    });
}

#[cfg(not(any(windows, target_os = "macos")))]
async fn show<R: Runtime>(_app: AppHandle<R>, _title: String, _body: String, _chat_id: String) -> Result<()> {
    Err("Notifications aren't available on this system yet.".into())
}
