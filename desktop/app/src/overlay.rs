//! The computer-use overlay, in two borderless always-on-top windows:
//! - "computer-canvas": transparent and click-through (the mouse ignores it), covering the monitor
//!   being worked on; draws the model's marks, the ring where it is about to click, and the optional
//!   live preview.
//! - "computer-pill": a small, clickable pill at the top of that monitor with what the model is
//!   doing and Stop / Resume buttons.
//!
//! Both load the app's `/overlay?part=…` page, which talks to the host's local API for state, so
//! these commands only create, place, show and hide the windows.

use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// The same `window.__CLANKER_DESKTOP__` script the main window gets, so the host token is there.
pub struct OverlayScript(pub String);

fn script<R: Runtime>(app: &AppHandle<R>) -> String {
    app.state::<OverlayScript>().0.clone()
}

#[allow(clippy::too_many_arguments)]
fn place<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    url: &str,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    click_through: bool,
) -> Result<WebviewWindow<R>, String> {
    if let Some(existing) = app.get_webview_window(label) {
        let _ = existing.set_position(LogicalPosition::new(x, y));
        let _ = existing.set_size(LogicalSize::new(width.max(1.0), height.max(1.0)));
        return Ok(existing);
    }
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(url.into()))
        .title("Clanker Computer")
        .position(x, y)
        .inner_size(width.max(1.0), height.max(1.0))
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible(false)
        .initialization_script(&script(app))
        // The overlay goes on drawing and polling while it isn't in front. macOS 14+; 13 ignores it.
        .background_throttling(BackgroundThrottlingPolicy::Disabled);
    // Browser arguments are WebView2's alone.
    #[cfg(windows)]
    let builder = builder.additional_browser_args(crate::BROWSER_ARGS);
    let window = builder.build().map_err(|e| e.to_string())?;
    if click_through {
        let _ = window.set_ignore_cursor_events(true);
    }
    Ok(window)
}

/// Shows the overlay over a monitor: its logical top-left and logical size.
/// The web export is a single-page app (one `index.html`), so the route path is resolved by the
/// page's router in dev and in release builds alike.
fn route(part: &str) -> String {
    format!("/overlay?part={part}")
}

#[tauri::command]
pub async fn overlay_show<R: Runtime>(app: AppHandle<R>, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    let canvas_url = route("canvas");
    let pill_url = route("pill");
    let canvas = place(&app, "computer-canvas", &canvas_url, x, y, width, height, true)?;
    canvas.show().map_err(|e| e.to_string())?;
    let pill_w = 460.0_f64.min((width - 24.0).max(260.0));
    let pill_h = 64.0;
    let pill_x = x + (width - pill_w) / 2.0;
    let pill_y = y + 14.0;
    let pill = place(&app, "computer-pill", &pill_url, pill_x, pill_y, pill_w, pill_h, false)?;
    pill.show().map_err(|e| e.to_string())?;
    let _ = canvas.set_always_on_top(true);
    let _ = pill.set_always_on_top(true);
    Ok(())
}

/// Moves the overlay when the active monitor changes during a session.
#[tauri::command]
pub async fn overlay_move<R: Runtime>(app: AppHandle<R>, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    if let Some(canvas) = app.get_webview_window("computer-canvas") {
        let _ = canvas.set_position(LogicalPosition::new(x, y));
        let _ = canvas.set_size(LogicalSize::new(width.max(1.0), height.max(1.0)));
    }
    if let Some(pill) = app.get_webview_window("computer-pill") {
        let pill_w = 460.0_f64.min((width - 24.0).max(260.0));
        let _ = pill.set_position(LogicalPosition::new(x + (width - pill_w) / 2.0, y + 14.0));
    }
    Ok(())
}

#[tauri::command]
pub async fn overlay_hide<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    for label in ["computer-canvas", "computer-pill"] {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.hide();
        }
    }
    Ok(())
}
