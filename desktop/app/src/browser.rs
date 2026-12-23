//! The workbench's browser: real webviews laid over the app window where the page keeps a browser
//! pane, so any site loads as it would in a browser (an iframe can't show most sites).
//!
//! The page owns the layout. It creates a webview per browser tab, tells it where its pane is
//! whenever that moves, hides it while the tab isn't showing, and polls for its address and title.
//!
//! The browser tools (src/lib/tools/browser.ts) drive the same webviews: they read and act on a page
//! with scripts (browser_eval) and, on Windows, the DevTools protocol (browser_cdp). A browser they
//! drive is moved out of sight rather than hidden, so it goes on painting and can still be clicked
//! and captured while its tab isn't showing.
//! Only the app's own page may call these commands: the sites in the browsers can't drive them.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Runtime, Url, Webview, WebviewUrl};

#[derive(Clone, Default, Serialize)]
pub struct PageState {
    pub url: String,
    pub title: String,
    pub loading: bool,
    /// The agent drives it.
    #[serde(skip)]
    driven: bool,
    /// The page has it on screen.
    #[serde(skip)]
    shown: bool,
}

#[derive(Default)]
pub struct Browsers(Mutex<HashMap<String, PageState>>);

type Result<T> = std::result::Result<T, String>;

/// Where a driven browser waits while its tab isn't showing: far outside the window.
const AWAY: f64 = -20000.0;

/// How long a page has to answer a script or a DevTools call.
const ANSWER: Duration = Duration::from_secs(15);
const SILENT: &str = "The page didn't answer. It may be busy, or showing a dialog of its own.";

/// Commands come only from the app's own page.
fn from_app<R: Runtime>(caller: &Webview<R>) -> Result<()> {
    if caller.label() == "main" {
        Ok(())
    } else {
        Err("Not allowed.".into())
    }
}

/// Labels the page may use: its own browsers only, never the app's webview.
fn checked(label: &str) -> Result<&str> {
    if label.starts_with("browser-") && label.len() < 64 && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        Ok(label)
    } else {
        Err(format!("Bad browser label \"{label}\"."))
    }
}

/// Web addresses only: a site can't be made to open files or other apps through the browser.
fn web_url(input: &str) -> Result<Url> {
    let url: Url = input.parse().map_err(|e| format!("Not a web address: {e}"))?;
    match url.scheme() {
        "http" | "https" | "about" => Ok(url),
        other => Err(format!("The browser opens web pages, not {other}: links.")),
    }
}

fn update<R: Runtime>(app: &AppHandle<R>, label: &str, f: impl FnOnce(&mut PageState)) {
    let browsers = app.state::<Browsers>();
    let mut map = browsers.0.lock().unwrap();
    if let Some(state) = map.get_mut(label) {
        f(state);
    }
}

fn get<R: Runtime>(app: &AppHandle<R>, label: &str) -> Result<Webview<R>> {
    app.get_webview(checked(label)?).ok_or_else(|| "That browser has closed.".to_string())
}

/// The workbench's shortcuts (Workbench.tsx) pressed while a browser has the keyboard, which the app's
/// page never sees: taken from the site and played to the app's page, which gets the keyboard back so
/// what opens can be typed in. WebView2 only.
#[cfg(windows)]
fn forward_shortcuts<R: Runtime>(app: &AppHandle<R>, browser: &Webview<R>) {
    use webview2_com::AcceleratorKeyPressedEventHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_KEY_EVENT_KIND, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN,
        COREWEBVIEW2_PHYSICAL_KEY_STATUS,
    };

    #[link(name = "user32")]
    extern "system" {
        fn GetKeyState(key: i32) -> i16;
    }
    const SHIFT: i32 = 0x10;
    const CTRL: i32 = 0x11;
    const ALT: i32 = 0x12;

    let app = app.clone();
    let _ = browser.with_webview(move |platform| {
        let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
            let mut key = 0u32;
            let mut status = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default();
            unsafe {
                args.KeyEventKind(&mut kind)?;
                args.VirtualKey(&mut key)?;
                args.PhysicalKeyStatus(&mut status)?;
            }
            if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN {
                return Ok(());
            }
            let held = |key| unsafe { GetKeyState(key) } < 0;
            let alt = held(ALT);
            let Some((name, code)) = shortcut(key, status.ScanCode, held(CTRL), alt, held(SHIFT)) else { return Ok(()) };
            unsafe { args.SetHandled(true)? };
            if status.WasKeyDown.as_bool() {
                return Ok(());
            }
            // Once this event is over: the keyboard can't move while WebView2 waits for the answer.
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let Some(page) = app.get_webview("main") else { return };
                let _ = page.set_focus();
                let _ = page.eval(format!(
                    "window.dispatchEvent(new KeyboardEvent('keydown', {{ key: '{name}', code: '{code}', ctrlKey: true, altKey: {alt}, cancelable: true }}))"
                ));
            });
            Ok(())
        }));
        let mut token = 0i64;
        let _ = unsafe { platform.controller().add_AcceleratorKeyPressed(&handler, &mut token) };
    });
}

/// The key's name and code, as a page's keydown has them, when it's one of the workbench's shortcuts:
/// Ctrl+T, Ctrl+B, Ctrl+` or Ctrl+Alt+B. The backquote goes by its place on the keyboard, as its
/// virtual key differs between layouts.
#[cfg(windows)]
fn shortcut(key: u32, scan: u32, ctrl: bool, alt: bool, shift: bool) -> Option<(&'static str, &'static str)> {
    if !ctrl || shift {
        return None;
    }
    match (key, scan) {
        (0x42, _) => Some(("b", "KeyB")),
        (0x54, _) if !alt => Some(("t", "KeyT")),
        (_, 0x29) if !alt => Some(("`", "Backquote")),
        _ => None,
    }
}

/// Opens a browser at `url` over the given part of the window, or moves an open one there. With
/// `background`, it's the agent taking a browser: a new one starts out of sight at that size, and an
/// open one stays where it is.
#[tauri::command]
pub async fn browser_open<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    label: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    background: Option<bool>,
) -> Result<()> {
    from_app(&webview)?;
    let label = checked(&label)?.to_string();
    let background = background.unwrap_or(false);
    let position = LogicalPosition::new(x, y);
    let size = LogicalSize::new(width.max(1.0), height.max(1.0));
    if let Some(existing) = app.get_webview(&label) {
        if background {
            let mut shown = false;
            update(&app, &label, |s| {
                s.driven = true;
                shown = s.shown;
            });
            if !shown {
                existing.set_position(LogicalPosition::new(AWAY, 0.0)).map_err(|e| e.to_string())?;
                existing.show().map_err(|e| e.to_string())?;
            }
            return Ok(());
        }
        existing.set_position(position).map_err(|e| e.to_string())?;
        existing.set_size(size).map_err(|e| e.to_string())?;
        return Ok(());
    }
    let start = web_url(&url)?;
    let blank = start.as_str() == "about:blank";
    app.state::<Browsers>()
        .0
        .lock()
        .unwrap()
        .insert(label.clone(), PageState { url: start.to_string(), loading: true, driven: background, ..PageState::default() });

    let on_load = app.clone();
    let on_title = app.clone();
    let on_popup = app.clone();
    let popup_label = label.clone();
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(start))
        // A browser hidden behind another tab keeps running at full speed. macOS 14+; 13 ignores it.
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        // The agent opening one mustn't take the keyboard from what the user is typing, nor a blank one
        // from its address bar.
        .focused(!background && !blank);
    // Browser arguments are WebView2's alone.
    #[cfg(windows)]
    let builder = builder.additional_browser_args(crate::BROWSER_ARGS);
    let builder = builder
        .on_page_load(move |w, payload| {
            let url = payload.url().to_string();
            let loading = matches!(payload.event(), PageLoadEvent::Started);
            update(&on_load, w.label(), |s| {
                s.url = url;
                s.loading = loading;
            });
        })
        .on_document_title_changed(move |w, title| update(&on_title, w.label(), |s| s.title = title))
        // Links that would open a new window open in the same browser instead.
        .on_new_window(move |url, _features| {
            let app = on_popup.clone();
            let label = popup_label.clone();
            if matches!(url.scheme(), "http" | "https") {
                tauri::async_runtime::spawn(async move {
                    if let Some(w) = app.get_webview(&label) {
                        let _ = w.navigate(url);
                    }
                });
            }
            NewWindowResponse::Deny
        });
    let window = webview.window();
    let position = if background { LogicalPosition::new(AWAY, 0.0) } else { position };
    let browser = window.add_child(builder, position, size).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    forward_shortcuts(&app, &browser);
    #[cfg(not(windows))]
    let _ = browser;
    Ok(())
}

/// Moves a browser, or hides it while its tab isn't showing.
#[tauri::command]
pub async fn browser_place<R: Runtime>(
    app: AppHandle<R>,
    webview: Webview<R>,
    label: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
) -> Result<()> {
    from_app(&webview)?;
    let w = get(&app, &label)?;
    let mut driven = false;
    update(&app, &label, |s| {
        s.shown = visible;
        driven = s.driven;
    });
    if visible {
        w.set_position(LogicalPosition::new(x, y)).map_err(|e| e.to_string())?;
        w.set_size(LogicalSize::new(width.max(1.0), height.max(1.0))).map_err(|e| e.to_string())?;
        w.show().map_err(|e| e.to_string())?;
    } else if driven {
        w.set_position(LogicalPosition::new(AWAY, 0.0)).map_err(|e| e.to_string())?;
    } else {
        w.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn browser_navigate<R: Runtime>(app: AppHandle<R>, webview: Webview<R>, label: String, url: String) -> Result<()> {
    from_app(&webview)?;
    let url = web_url(&url)?;
    let w = get(&app, &label)?;
    update(&app, &label, |s| {
        s.url = url.to_string();
        s.loading = true;
    });
    w.navigate(url).map_err(|e| e.to_string())
}

/// back, forward, reload or stop.
#[tauri::command]
pub async fn browser_action<R: Runtime>(app: AppHandle<R>, webview: Webview<R>, label: String, action: String) -> Result<()> {
    from_app(&webview)?;
    let w = get(&app, &label)?;
    let script = match action.as_str() {
        "back" => "history.back()",
        "forward" => "history.forward()",
        "stop" => "window.stop()",
        "reload" => return w.reload().map_err(|e| e.to_string()),
        "focus" => return w.set_focus().map_err(|e| e.to_string()),
        other => return Err(format!("Unknown browser action \"{other}\".")),
    };
    w.eval(script).map_err(|e| e.to_string())
}

/// Runs a script in the page and returns its value as JSON.
#[tauri::command]
pub async fn browser_eval<R: Runtime>(app: AppHandle<R>, webview: Webview<R>, label: String, script: String) -> Result<String> {
    from_app(&webview)?;
    let w = get(&app, &label)?;
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let tx = Mutex::new(Some(tx));
    w.eval_with_callback(script, move |value| {
        if let Some(tx) = tx.lock().unwrap().take() {
            let _ = tx.send(value);
        }
    })
    .map_err(|e| e.to_string())?;
    tokio::time::timeout(ANSWER, rx).await.ok().and_then(|r| r.ok()).ok_or_else(|| SILENT.to_string())
}

/// Calls a DevTools protocol method on the page, for input the page trusts and for screenshots.
/// WebView2 only.
#[tauri::command]
pub async fn browser_cdp<R: Runtime>(app: AppHandle<R>, webview: Webview<R>, label: String, method: String, params: String) -> Result<String> {
    from_app(&webview)?;
    let w = get(&app, &label)?;
    #[cfg(windows)]
    {
        use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
        use windows_core::HSTRING;

        let (tx, rx) = tokio::sync::oneshot::channel::<Result<String>>();
        w.with_webview(move |platform| {
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, json| {
                let _ = tx.send(match status {
                    Ok(()) => Ok(json),
                    Err(e) => Err(format!("The browser refused that: {e} {json}")),
                });
                Ok(())
            }));
            // A call that fails here drops the handler, and with it the sender.
            let _ = unsafe {
                platform
                    .controller()
                    .CoreWebView2()
                    .and_then(|core| core.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(params), &handler))
            };
        })
        .map_err(|e| e.to_string())?;
        tokio::time::timeout(ANSWER, rx).await.ok().and_then(|r| r.ok()).unwrap_or_else(|| Err(SILENT.to_string()))
    }
    #[cfg(not(windows))]
    {
        let _ = (w, method, params);
        Err("The DevTools protocol is only available on Windows.".into())
    }
}

/// The address, title and loading state of the browsers named.
#[tauri::command]
pub fn browser_state<R: Runtime>(app: AppHandle<R>, webview: Webview<R>, labels: Vec<String>) -> Result<HashMap<String, PageState>> {
    from_app(&webview)?;
    let map = app.state::<Browsers>().0.lock().unwrap().clone();
    Ok(labels.into_iter().filter_map(|l| map.get(&l).cloned().map(|s| (l, s))).collect())
}

#[tauri::command]
pub async fn browser_close<R: Runtime>(app: AppHandle<R>, webview: Webview<R>, label: String) -> Result<()> {
    from_app(&webview)?;
    let label = checked(&label)?.to_string();
    app.state::<Browsers>().0.lock().unwrap().remove(&label);
    if let Some(w) = app.get_webview(&label) {
        w.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Closes every browser the page doesn't list: ones left from before the page reloaded.
#[tauri::command]
pub async fn browser_keep<R: Runtime>(app: AppHandle<R>, webview: Webview<R>, labels: Vec<String>) -> Result<()> {
    from_app(&webview)?;
    let stale: Vec<String> = app
        .state::<Browsers>()
        .0
        .lock()
        .unwrap()
        .keys()
        .filter(|l| !labels.contains(l))
        .cloned()
        .collect();
    for label in stale {
        app.state::<Browsers>().0.lock().unwrap().remove(&label);
        if let Some(w) = app.get_webview(&label) {
            let _ = w.close();
        }
    }
    Ok(())
}

/// Hides every browser, for while something in the app needs the whole window (a dialog, say).
#[tauri::command]
pub async fn browser_hide_all<R: Runtime>(app: AppHandle<R>, webview: Webview<R>) -> Result<()> {
    from_app(&webview)?;
    let labels: Vec<String> = app.state::<Browsers>().0.lock().unwrap().keys().cloned().collect();
    for label in labels {
        if let Some(w) = app.get_webview(&label) {
            let _ = w.hide();
        }
    }
    Ok(())
}

#[cfg(all(test, windows))]
mod tests {
    use super::shortcut;

    #[test]
    fn only_the_workbench_shortcuts_are_taken_from_a_site() {
        assert_eq!(shortcut(0x54, 0x14, true, false, false), Some(("t", "KeyT")));
        assert_eq!(shortcut(0x42, 0x30, true, false, false), Some(("b", "KeyB")));
        assert_eq!(shortcut(0x42, 0x30, true, true, false), Some(("b", "KeyB")), "Ctrl+Alt+B");
        assert_eq!(shortcut(0xC0, 0x29, true, false, false), Some(("`", "Backquote")));
        assert_eq!(shortcut(0xDF, 0x29, true, false, false), Some(("`", "Backquote")), "a UK keyboard");
        assert_eq!(shortcut(0x54, 0x14, false, false, false), None, "plain typing");
        assert_eq!(shortcut(0x54, 0x14, true, false, true), None, "Ctrl+Shift+T");
        assert_eq!(shortcut(0x43, 0x2E, true, false, false), None, "Ctrl+C");
    }
}
