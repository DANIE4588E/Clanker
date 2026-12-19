//! Computer use on screen, in two borderless always-on-top windows:
//! - "computer-orb": the small Clanker orb the session lives in. It sits at the top left of the
//!   screen until dragged, with a bar beside it that always shows what the user said and what the
//!   session is doing, and opens into a menu (microphone, open Clanker, stop, questions to allow)
//!   when clicked.
//! - "computer-canvas": transparent and click-through (the mouse ignores it), covering the monitor
//!   being worked on; draws the model's marks while there are some.
//!
//! Neither window takes the keyboard focus when clicked (the app being worked on keeps it), and
//! both are left out of screen captures, so the model never sees Clanker's own controls.
//! Both load the app's `/overlay?part=…` page, which talks to the host's local API for state, so
//! these commands only create, place, show and hide the windows.

use std::sync::Mutex;

use serde::Serialize;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, PhysicalPosition, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// The same `window.__CLANKER_DESKTOP__` script the main window gets, so the host token is there.
pub struct OverlayScript(pub String);

/// Where the orb sits (physical top-left of the orb itself), kept between sessions while the app
/// runs, and how its window is laid out around it.
#[derive(Default)]
pub struct Orb(Mutex<OrbState>);

#[derive(Default)]
struct OrbState {
    ready: Option<tokio::sync::oneshot::Sender<()>>,
    home: Option<PhysicalPosition<i32>>,
    /// The window's logical size, as the page last asked for it.
    size: Option<(f64, f64)>,
    /// The orb is in the window's right (bottom) corner: the bar or menu opens leftwards (upwards).
    right: bool,
    bottom: bool,
}

const ORB_LABEL: &str = "computer-orb";
const CANVAS_LABEL: &str = "computer-canvas";
/// The orb's square in the window, in logical pixels (the orb plus room for its glow).
const ORB_SIZE: f64 = 76.0;
/// The window before the page asks for a size: the orb and its bar.
const BAR_SIZE: (f64, f64) = (380.0, ORB_SIZE);
/// Gap from the screen's top-left corner for a first-time orb.
const ORB_MARGIN: f64 = 14.0;

fn script<R: Runtime>(app: &AppHandle<R>) -> String {
    app.state::<OverlayScript>().0.clone()
}

/// The web export is a single-page app (one `index.html`), so the route path is resolved by the
/// page's router in dev and in release builds alike.
fn route(part: &str) -> String {
    format!("/overlay?part={part}")
}

fn build<R: Runtime>(app: &AppHandle<R>, label: &str, part: &str, x: f64, y: f64, width: f64, height: f64) -> Result<WebviewWindow<R>, String> {
    let mut init = script(app);
    if label == ORB_LABEL {
        init.push('\n');
        init.push_str(include_str!("orb-startup.js"));
    }
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(route(part).into()))
        .title("Clanker Computer")
        .position(x, y)
        .inner_size(width.max(1.0), height.max(1.0))
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        // Clicking it must not take the focus from the app being worked on.
        .focused(false)
        .focusable(false)
        // Screenshots the model sees leave it out (Windows 10 2004 and later).
        .content_protected(true)
        .visible(false)
        .initialization_script(&init)
        // The overlays go on drawing and polling while they aren't in front. macOS 14+; 13 ignores it.
        .background_throttling(BackgroundThrottlingPolicy::Disabled);
    // Browser arguments are WebView2's alone.
    #[cfg(windows)]
    let builder = builder.additional_browser_args(crate::BROWSER_ARGS);
    builder.build().map_err(|e| e.to_string())
}

// ---- Canvas (marks, ring, preview) ---------------------------------------------------------------

/// Shows the canvas over a monitor: its logical top-left and logical size.
#[tauri::command]
pub async fn overlay_show<R: Runtime>(app: AppHandle<R>, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    let canvas = match app.get_webview_window(CANVAS_LABEL) {
        Some(existing) => {
            let _ = existing.set_position(LogicalPosition::new(x, y));
            let _ = existing.set_size(LogicalSize::new(width.max(1.0), height.max(1.0)));
            existing
        }
        None => {
            let canvas = build(&app, CANVAS_LABEL, "canvas", x, y, width, height)?;
            let _ = canvas.set_ignore_cursor_events(true);
            canvas
        }
    };
    canvas.show().map_err(|e| e.to_string())?;
    let _ = canvas.set_always_on_top(true);
    // The orb stays above the canvas.
    if let Some(orb) = app.get_webview_window(ORB_LABEL) {
        let _ = orb.set_always_on_top(true);
    }
    Ok(())
}

/// Moves the canvas when the active monitor changes during a session.
#[tauri::command]
pub async fn overlay_move<R: Runtime>(app: AppHandle<R>, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    if let Some(canvas) = app.get_webview_window(CANVAS_LABEL) {
        let _ = canvas.set_position(LogicalPosition::new(x, y));
        let _ = canvas.set_size(LogicalSize::new(width.max(1.0), height.max(1.0)));
    }
    Ok(())
}

#[tauri::command]
pub async fn overlay_hide<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(CANVAS_LABEL) {
        let _ = window.hide();
    }
    Ok(())
}

// ---- Orb -----------------------------------------------------------------------------------------

/// The orb's default home: the top left of the primary screen's work area.
fn default_home<R: Runtime>(app: &AppHandle<R>) -> PhysicalPosition<i32> {
    match app.primary_monitor().ok().flatten() {
        Some(m) => {
            let area = m.work_area();
            let margin = (ORB_MARGIN * m.scale_factor()).round() as i32;
            PhysicalPosition::new(area.position.x + margin, area.position.y + margin)
        }
        None => PhysicalPosition::new(ORB_MARGIN as i32, ORB_MARGIN as i32),
    }
}

/// Where the orb is now: the window's position plus the orb's corner within it.
fn current_home<R: Runtime>(orb: &WebviewWindow<R>, st: &OrbState) -> Option<PhysicalPosition<i32>> {
    let pos = orb.outer_position().ok()?;
    let scale = orb.scale_factor().unwrap_or(1.0);
    let (w, h) = st.size.unwrap_or(BAR_SIZE);
    let orb_px = (ORB_SIZE * scale).round() as i32;
    let dx = if st.right { (w * scale).round() as i32 - orb_px } else { 0 };
    let dy = if st.bottom { (h * scale).round() as i32 - orb_px } else { 0 };
    Some(PhysicalPosition::new(pos.x + dx, pos.y + dy))
}

/// Sizes the window (logical `width` × `height`) around the orb's home: the rest of it to the right
/// and below, or to the left and above where the screen ends.
fn place<R: Runtime>(app: &AppHandle<R>, orb: &WebviewWindow<R>, st: &mut OrbState, width: f64, height: f64) -> OrbLayout {
    let home = st.home.unwrap_or_else(|| default_home(app));
    let scale = orb.scale_factor().unwrap_or(1.0);
    let orb_px = (ORB_SIZE * scale).round() as i32;
    let (w, h) = ((width * scale).round() as i32, (height * scale).round() as i32);
    let area = orb
        .monitor_from_point(home.x as f64 + 1.0, home.y as f64 + 1.0)
        .ok()
        .flatten()
        .or_else(|| orb.current_monitor().ok().flatten())
        .map(|m| *m.work_area());
    let (right, bottom) = match area {
        Some(a) => (home.x + w > a.position.x + a.size.width as i32, home.y + h > a.position.y + a.size.height as i32),
        None => (false, false),
    };
    let (ax, ay) = area.map(|a| (a.position.x, a.position.y)).unwrap_or((i32::MIN, i32::MIN));
    let x = if right { (home.x + orb_px - w).max(ax) } else { home.x };
    let y = if bottom { (home.y + orb_px - h).max(ay) } else { home.y };
    st.home = Some(home);
    st.size = Some((width, height));
    st.right = right;
    st.bottom = bottom;
    // Setting the same position again would still count as a move to the page watching for drags.
    if orb.outer_position().ok() != Some(PhysicalPosition::new(x, y)) {
        let _ = orb.set_position(PhysicalPosition::new(x, y));
    }
    let _ = orb.set_size(LogicalSize::new(width, height));
    OrbLayout { right, bottom }
}

/// The native window can be visible while its webview is still empty.
#[tauri::command]
pub fn orb_ready(orb: tauri::State<'_, Orb>) {
    if let Some(sender) = orb.0.lock().unwrap().ready.take() {
        let _ = sender.send(());
    }
}

/// Show the orb before the main window can minimize. Reuse the loaded page on later runs.
#[tauri::command]
pub async fn orb_show<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let state = app.state::<Orb>();
    let mut ready = None;
    let orb = match app.get_webview_window(ORB_LABEL) {
        Some(existing) => existing,
        None => {
            let (tx, rx) = tokio::sync::oneshot::channel();
            state.0.lock().unwrap().ready = Some(tx);
            ready = Some(rx);
            build(&app, ORB_LABEL, "orb", 0.0, 0.0, BAR_SIZE.0, BAR_SIZE.1)?
        }
    };
    if orb.is_minimized().unwrap_or(false) {
        orb.unminimize().map_err(|e| e.to_string())?;
    }
    {
        let mut st = state.0.lock().unwrap();
        place(&app, &orb, &mut st, BAR_SIZE.0, BAR_SIZE.1);
    }
    orb.show().map_err(|e| e.to_string())?;
    let _ = orb.set_always_on_top(true);
    if let Some(rx) = ready {
        // Discard an unresponsive webview so a later session cannot reuse a blank window.
        match tokio::time::timeout(std::time::Duration::from_secs(5), rx).await {
            Ok(Ok(())) => {}
            Ok(Err(_)) => return Err("The session ended while the orb was opening.".into()),
            Err(_) => {
                let _ = orb.destroy();
                return Err("The orb did not appear.".into());
            }
        }
    }
    Ok(())
}

/// Hides the orb and remembers where it was for the next session.
#[tauri::command]
pub async fn orb_hide<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    if let Some(orb) = app.get_webview_window(ORB_LABEL) {
        let orb_state = app.state::<Orb>();
        let mut st = orb_state.0.lock().unwrap();
        st.ready.take();
        if orb.is_visible().unwrap_or(false) && !orb.is_minimized().unwrap_or(false) {
            st.home = current_home(&orb, &st).or(st.home);
        }
        drop(st);
        let _ = orb.hide();
    }
    Ok(())
}

/// Which corner of the window the orb sits in, so the page lays the bar or menu out around it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrbLayout {
    right: bool,
    bottom: bool,
}

/// Resizes the orb's window to `width` × `height` (logical): the bar beside the orb, or the open
/// menu. The orb keeps its place on screen, wherever it was dragged.
#[tauri::command]
pub async fn orb_layout<R: Runtime>(app: AppHandle<R>, width: f64, height: f64) -> Result<OrbLayout, String> {
    let orb = app.get_webview_window(ORB_LABEL).ok_or("The orb isn't open.")?;
    let orb_state = app.state::<Orb>();
    let mut st = orb_state.0.lock().unwrap();
    if orb.is_visible().unwrap_or(false) {
        st.home = current_home(&orb, &st).or(st.home);
    }
    Ok(place(&app, &orb, &mut st, width.max(ORB_SIZE), height.max(ORB_SIZE)))
}

/// Starts moving the orb with the mouse (the page calls it once a press turns into a drag).
#[tauri::command]
pub async fn orb_drag<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let orb = app.get_webview_window(ORB_LABEL).ok_or("The orb isn't open.")?;
    orb.start_dragging().map_err(|e| e.to_string())
}
