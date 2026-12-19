//! The workbench's browser: real webviews laid over the app window where the page keeps a browser
//! pane, so any site loads as it would in a browser (an iframe can't show most sites).
//!
//! The page owns the layout. It creates a webview per browser tab, tells it where its pane is
//! whenever that moves, hides it while the tab isn't showing, and polls for its address and title.
//! Only the app's own page may call these commands: the sites in the browsers can't drive them.

use std::collections::HashMap;
use std::sync::Mutex;

use serde::Serialize;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Runtime, Url, Webview, WebviewUrl};

#[derive(Clone, Default, Serialize)]
pub struct PageState {
    pub url: String,
    pub title: String,
    pub loading: bool,
}

#[derive(Default)]
pub struct Browsers(Mutex<HashMap<String, PageState>>);

type Result<T> = std::result::Result<T, String>;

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

/// Opens a browser at `url` over the given part of the window, or moves an open one there.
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
) -> Result<()> {
    from_app(&webview)?;
    let label = checked(&label)?.to_string();
    let position = LogicalPosition::new(x, y);
    let size = LogicalSize::new(width.max(1.0), height.max(1.0));
    if let Some(existing) = app.get_webview(&label) {
        existing.set_position(position).map_err(|e| e.to_string())?;
        existing.set_size(size).map_err(|e| e.to_string())?;
        return Ok(());
    }
    let start = web_url(&url)?;
    app.state::<Browsers>()
        .0
        .lock()
        .unwrap()
        .insert(label.clone(), PageState { url: start.to_string(), title: String::new(), loading: true });

    let on_load = app.clone();
    let on_title = app.clone();
    let on_popup = app.clone();
    let popup_label = label.clone();
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(start))
        // A browser hidden behind another tab keeps running at full speed. macOS 14+; 13 ignores it.
        .background_throttling(BackgroundThrottlingPolicy::Disabled);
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
    window.add_child(builder, position, size).map_err(|e| e.to_string())?;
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
    if visible {
        w.set_position(LogicalPosition::new(x, y)).map_err(|e| e.to_string())?;
        w.set_size(LogicalSize::new(width.max(1.0), height.max(1.0))).map_err(|e| e.to_string())?;
        w.show().map_err(|e| e.to_string())?;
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
