//! Computer use on Windows and macOS: screen capture (xcap), synthetic input (enigo, and CGEvent
//! on macOS), UI listings (UI Automation on Windows; the AX tree on macOS) and window management
//! (Win32; CGWindowList, NSWorkspace and AX on macOS).
//!
//! This module is mechanism only: it sees and acts. What an action is allowed, when to ask the
//! user, and the drivers (tool loop or live model) live in the app's TypeScript. The host also
//! keeps the overlay's state: caption, AI cursor target, annotations with expiry, last frame,
//! stop flag and a small event log the overlay long-polls.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Notify;

pub const MAX_ELEMENTS: usize = 300;
const MAX_NAME: usize = 90;
const DURATION_BUDGET_MS: u128 = 1100;
/// How long an app gets to react to input before the screen is read back.
const SETTLE: Duration = Duration::from_millis(60);

// ---- Shared types ----------------------------------------------------------------------------

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub seq: u64,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    pub id: u64,
    /// "circle", "box", "arrow" or "label". x/y is the top-left of the box (for arrows, the start).
    pub shape: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

#[derive(Clone, Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale: f32,
    pub monitors: usize,
    pub virt_x: i32,
    pub virt_y: i32,
    pub virt_width: i32,
    pub virt_height: i32,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusedInfo {
    pub role: String,
    pub name: String,
    pub is_password: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Element {
    #[serde(skip)]
    pub cx: i32,
    #[serde(skip)]
    pub cy: i32,
    #[serde(skip)]
    pub role: String,
    #[serde(skip)]
    pub name: String,
    #[serde(skip)]
    pub is_password: bool,
}

#[derive(Clone)]
struct Frame {
    seq: u64,
    jpeg: String,
    width: u32,
    height: u32,
    origin_x: i32,
    origin_y: i32,
    screen_width: u32,
    screen_height: u32,
}

// Windows process names end in `.exe`: only the Windows module (and the test below) calls this, so
// on macOS and Linux it would otherwise be dead code.
#[cfg_attr(not(windows), allow(dead_code))]
fn executable_name(app: &str) -> Option<String> {
    let name = app.trim().rsplit(['/', '\\']).next()?.to_ascii_lowercase();
    if name.is_empty() || name.contains(':') {
        return None;
    }
    if name.ends_with(".exe") {
        Some(name)
    } else if !name.contains('.') {
        Some(format!("{name}.exe"))
    } else {
        None
    }
}

struct Inner {
    armed: bool,
    seq: u64,
    elements: Vec<Element>,
    /// The window `elements` were read from.
    elements_window: isize,
    caption: String,
    busy: bool,
    cursor_target: Option<(i32, i32)>,
    annotations: Vec<(u64, Annotation, Instant)>,
    annotation_seq: u64,
    frame: Option<Frame>,
    frame_seq: u64,
    stop_requested: bool,
    session_started: Option<Instant>,
    active_monitor: Option<MonitorInfo>,
    /// The last foreground window that isn't one of Clanker's own (main window, orb, overlay). When
    /// Clanker's window has the focus, observations and input go to this one instead.
    last_external: Option<isize>,
    /// What the orb shows, as the page that drives the session last published it.
    ui: Value,
}

pub struct Computer {
    inner: Mutex<Inner>,
    events: Mutex<VecDeque<Event>>,
    next_event: AtomicU64,
    notify: Notify,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActRequest {
    action: Action,
    #[serde(default)]
    observe: Option<ObserveOpts>,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ObserveOpts {
    #[serde(default)]
    pub screenshot: bool,
    pub max_edge: Option<u32>,
    pub quality: Option<u8>,
    /// Between the steps of a batch: only the window in front and what has the focus. The elements
    /// of the last full listing keep their numbers.
    #[serde(default)]
    pub light: bool,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
enum Action {
    Click {
        element: Option<u32>,
        x: Option<i32>,
        y: Option<i32>,
        button: Option<String>,
        count: Option<u8>,
    },
    Type {
        text: String,
        /// The text is a password or code: keep it out of the caption the overlay shows.
        #[serde(default)]
        secret: bool,
    },
    Key {
        combo: String,
    },
    Scroll {
        x: Option<i32>,
        y: Option<i32>,
        dy: Option<i32>,
        dx: Option<i32>,
    },
    Drag {
        x1: i32,
        y1: i32,
        x2: i32,
        y2: i32,
        ms: Option<u64>,
    },
    Focus {
        window_id: Option<u64>,
        title: Option<String>,
        pid: Option<u32>,
    },
    OpenApp {
        app: String,
    },
    Wait {
        ms: u64,
    },
    Annotate {
        marks: Vec<Mark>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Mark {
    shape: Option<String>,
    element: Option<u32>,
    x: Option<f64>,
    y: Option<f64>,
    w: Option<f64>,
    h: Option<f64>,
    x2: Option<f64>,
    y2: Option<f64>,
    text: Option<String>,
    duration_ms: Option<u64>,
}

impl Computer {
    pub fn new() -> std::sync::Arc<Self> {
        let computer = std::sync::Arc::new(Computer {
            inner: Mutex::new(Inner {
                armed: false,
                seq: 0,
                elements: Vec::new(),
                elements_window: 0,
                caption: String::new(),
                busy: false,
                cursor_target: None,
                annotations: Vec::new(),
                annotation_seq: 0,
                frame: None,
                frame_seq: 0,
                stop_requested: false,
                session_started: None,
                active_monitor: None,
                last_external: None,
                ui: Value::Null,
            }),
            events: Mutex::new(VecDeque::new()),
            next_event: AtomicU64::new(1),
            notify: Notify::new(),
        });
        platform::install_stop_hook(std::sync::Arc::downgrade(&computer));
        computer
    }

    /// Visible top-level windows: for computer_window's list action and focus errors.
    pub fn windows(&self) -> Result<Value, String> {
        if !platform::SUPPORTED {
            return Err("Computer use isn't supported on this system.".into());
        }
        let list: Vec<Value> = platform::list_windows()
            .into_iter()
            .map(|w| {
                json!({
                    "windowId": w.hwnd as u64,
                    "title": w.title,
                    "process": w.process,
                    "pid": w.pid,
                    "x": w.rect.0, "y": w.rect.1,
                    "width": w.rect.2 - w.rect.0, "height": w.rect.3 - w.rect.1,
                })
            })
            .collect();
        Ok(json!({ "windows": list }))
    }

    pub fn status(&self) -> Value {
        let inner = self.inner.lock().unwrap();
        let status = json!({
            "supported": platform::SUPPORTED,
            "platform": std::env::consts::OS,
            "armed": inner.armed,
            "sessionStartedAt": inner.session_started.map(|t| t.elapsed().as_millis() as u64),
        });
        // macOS keeps the two permissions computer use needs; Settings → Computer offers rows for them.
        #[cfg(target_os = "macos")]
        let status = {
            let mut status = status;
            if let Some(o) = status.as_object_mut() {
                o.insert("accessibility".into(), json!(platform::accessibility_trusted()));
                o.insert("screenRecording".into(), json!(platform::screen_capture_allowed()));
            }
            status
        };
        status
    }

    fn push_event(&self, kind: &str, data: Option<Value>) {
        if let Ok(mut events) = self.events.lock() {
            let seq = self.next_event.fetch_add(1, Ordering::SeqCst);
            events.push_back(Event { seq, kind: kind.to_string(), data });
            while events.len() > 200 {
                events.pop_front();
            }
        }
        self.notify.notify_waiters();
    }

    /// Arms or disarms a computer session. Disarming clears everything the overlay shows.
    pub fn arm(&self, on: bool) -> u64 {
        let mut inner = self.inner.lock().unwrap();
        inner.armed = on;
        inner.stop_requested = false;
        inner.busy = false;
        inner.last_external = None;
        inner.ui = Value::Null;
        if on {
            inner.session_started = Some(Instant::now());
        } else {
            inner.caption.clear();
            inner.cursor_target = None;
            inner.annotations.clear();
            inner.session_started = None;
            inner.frame = None;
            inner.elements.clear();
        }
        // The driver must see even events arriving immediately after arming.
        self.next_event.load(Ordering::SeqCst) - 1
    }

    pub fn caption(&self, text: &str) {
        let mut inner = self.inner.lock().unwrap();
        inner.caption = text.to_string();
    }

    pub fn stop(&self) {
        {
            // Recover from a poisoned lock: on macOS this is called from the stop tap's FFI
            // callback, where a panic would unwind through CoreFoundation's run loop.
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            inner.stop_requested = true;
            inner.busy = false;
        }
        self.push_event("stop", None);
    }

    /// Retain the resume endpoint for older clients. Ordinary input no longer pauses a session.
    pub fn resume(&self) {
        self.push_event("resume", None);
    }

    /// What the orb polls: the session flags and the page's published `ui`, without frames.
    pub fn orb_state(&self) -> Value {
        let inner = self.inner.lock().unwrap();
        json!({
            "armed": inner.armed,
            "busy": inner.busy,
            "caption": inner.caption,
            "takeover": false,
            "stopRequested": inner.stop_requested,
            "ui": inner.ui,
        })
    }

    /// The driving page publishes what the orb should show (activity, transcript, a question).
    pub fn set_ui(&self, ui: Value) {
        self.inner.lock().unwrap().ui = ui;
    }

    /// A command from the orb (mute, answer, …) for the driving page, which long-polls events.
    pub fn command(&self, data: Value) {
        self.push_event("command", Some(data));
    }

    /// The window to look at and act on: the foreground one, unless that is Clanker's own (its
    /// main window, the orb or the overlay), in which case the last other window still on screen.
    fn work_window(&self) -> Option<platform::WinInfo> {
        let own = std::process::id();
        let fg = platform::foreground().ok();
        let mut inner = self.inner.lock().unwrap();
        match fg {
            Some(f) if f.pid != own => {
                inner.last_external = Some(f.hwnd);
                Some(f)
            }
            other => {
                let work = inner.last_external.and_then(platform::window_info)
                    .filter(|w| w.pid != own)
                    .or_else(|| platform::list_windows().into_iter().find(|w| w.pid != own && platform::window_info(w.hwnd).is_some()));
                inner.last_external = work.as_ref().map(|w| w.hwnd);
                work.or(other)
            }
        }
    }

    /// Before sending input: if Clanker's own window has the focus, give it back to the window the
    /// session works on, so keys and clicks don't land in Clanker.
    fn refocus_work_window(&self) -> Result<(), String> {
        let own = std::process::id();
        let fg = platform::foreground()?;
        if fg.pid != own {
            return Ok(());
        }
        let target = self.inner.lock().unwrap().last_external;
        let info = target.and_then(platform::window_info).filter(|w| w.pid != own)
            .ok_or("No external window selected. Use computer_window to focus one first.")?;
        platform::focus_hwnd(info.hwnd)
    }

    pub fn state(&self, frame_since: u64, frames: bool) -> Value {
        {
            let mut inner = self.inner.lock().unwrap();
            let now = Instant::now();
            inner.annotations.retain(|(_, _, expires)| *expires > now);
        }
        let inner = self.inner.lock().unwrap();
        let frame = inner.frame.as_ref().filter(|f| frames && f.seq != frame_since).map(|f| {
            json!({
                "seq": f.seq, "jpeg": f.jpeg, "width": f.width, "height": f.height,
                "originX": f.origin_x, "originY": f.origin_y, "screenWidth": f.screen_width, "screenHeight": f.screen_height,
            })
        });
        json!({
            "armed": inner.armed,
            "busy": inner.busy,
            "caption": inner.caption,
            "cursorTarget": inner.cursor_target.map(|(x, y)| json!({ "x": x, "y": y })),
            "annotations": inner.annotations.iter().map(|(_, a, _)| a).collect::<Vec<_>>(),
            "takeover": false,
            "stopRequested": inner.stop_requested,
            "monitor": inner.active_monitor,
            "lastObservationSeq": inner.seq,
            "frameSeq": inner.frame_seq,
            "frame": frame,
            "annotationSeq": inner.annotation_seq,
        })
    }

    pub async fn wait_events(&self, since: u64, wait_ms: u64) -> Value {
        let notified = self.notify.notified();
        let collect = |since: u64| -> (Vec<Event>, u64) {
            let events = self.events.lock().unwrap();
            let list: Vec<Event> = events.iter().filter(|e| e.seq > since).cloned().collect();
            let next = events.back().map(|e| e.seq).unwrap_or(since).max(since);
            (list, next)
        };
        let (list, next) = collect(since);
        let (list, next) = if list.is_empty() && wait_ms > 0 {
            let _ = tokio::time::timeout(Duration::from_millis(wait_ms.min(30_000)), notified).await;
            collect(since)
        } else {
            (list, next)
        };
        json!({ "events": list, "next": next })
    }

    pub fn observe(&self, screenshot: bool, max_edge: u32, quality: u8) -> Result<Value, String> {
        if !platform::SUPPORTED {
            return Err("Computer use isn't supported on this system.".into());
        }
        let secure = platform::secure_desktop();
        let fg = self.work_window();
        let cursor = platform::cursor_pos().unwrap_or((0, 0));
        let focus_point = match &fg {
            Some(f) if f.rect.2 - f.rect.0 > 40 && f.rect.3 - f.rect.1 > 40 => ((f.rect.0 + f.rect.2) / 2, (f.rect.1 + f.rect.3) / 2),
            _ => cursor,
        };
        let timing = std::env::var_os("CLANKER_COMPUTER_TIMING").is_some();
        let t_cap = Instant::now();
        let (monitor, img) = capture_screen(focus_point, screenshot)?;
        let cap_ms = t_cap.elapsed().as_millis();

        if secure {
            let inner = self.inner.lock().unwrap();
            return Ok(json!({
                "seq": 0,
                "app": { "title": "", "process": "", "pid": 0, "windowId": 0 },
                "screen": monitor,
                "listing": "The screen is locked or a security prompt is showing. Computer use pauses here; ask the user to handle it.",
                "elements": 0,
                "truncated": false,
                "focused": Value::Null,
                "cursor": { "x": cursor.0, "y": cursor.1 },
                "locked": true,
                "secureDesktop": true,
                "stopRequested": inner.stop_requested,
                "takeover": false,
            }));
        }

        let fg = fg.ok_or("No foreground window was found.")?;
        let t_uia = Instant::now();
        let walk = platform::uia_observe(fg.hwnd, fg.pid).unwrap_or_else(|e| platform::WalkOut {
            elements: Vec::new(),
            focused: None,
            note: Some(format!("(Couldn't read this window's controls: {e})")),
            truncated: false,
        });

        let uia_ms = t_uia.elapsed().as_millis();
        let mut listing = format!(
            "App: {} ({}) · {}×{} px at ({}, {})",
            if fg.title.is_empty() { "(untitled)" } else { &fg.title },
            if fg.process.is_empty() { "unknown" } else { &fg.process },
            monitor.width,
            monitor.height,
            monitor.x,
            monitor.y
        );
        if let Some(focused) = &walk.focused {
            let pass = if focused.is_password { " (password field)" } else { "" };
            listing.push_str(&format!("\nFocus: {} \"{}\"{}", focused.role, focused.name, pass));
        }
        if let Some(note) = &walk.note {
            listing.push_str(&format!("\n{note}"));
        }
        for (i, el) in walk.elements.iter().enumerate() {
            let name = if el.name.trim().is_empty() { String::new() } else { format!(" {}", quote(&el.name)) };
            let mut flags = Vec::new();
            if el.role == "Edit" || el.role == "Document" {
                flags.push("edit");
            }
            if el.is_password {
                flags.push("password");
            }
            let flag_text = if flags.is_empty() { String::new() } else { format!(" {}", flags.join(" ")) };
            listing.push_str(&format!("\n[{}] {}{} @({},{}){}", i + 1, el.role, name, el.cx, el.cy, flag_text));
        }
        if walk.truncated {
            listing.push_str("\n[More elements than fit; use a screenshot or narrow the task.]");
        }

        let mut frame_payload = Value::Null;
        let mut frame_seq_out = self.inner.lock().unwrap().frame_seq;
        let t_enc = Instant::now();
        let mut enc_ms = 0u128;
        if let Some(img) = img {
            let (jpeg, width, height) = encode_frame(&img, max_edge.max(320), quality.max(20));
            enc_ms = t_enc.elapsed().as_millis();
            frame_seq_out += 1;
            let frame = Frame { seq: frame_seq_out, jpeg: jpeg.clone(), width, height, origin_x: monitor.x, origin_y: monitor.y, screen_width: monitor.width, screen_height: monitor.height };
            frame_payload = json!({
                "jpeg": jpeg, "width": width, "height": height,
                "originX": monitor.x, "originY": monitor.y,
                "screenWidth": monitor.width, "screenHeight": monitor.height,
                "scale": width as f32 / monitor.width.max(1) as f32,
            });
            self.inner.lock().unwrap().frame = Some(frame);
        }

        if timing {
            eprintln!("computer observe: capture {cap_ms} ms, uia {uia_ms} ms, encode {enc_ms} ms, {} elements", walk.elements.len());
        }
        let (seq, stop) = {
            let mut inner = self.inner.lock().unwrap();
            inner.seq += 1;
            inner.elements = walk.elements.clone();
            inner.elements_window = fg.hwnd;
            inner.active_monitor = Some(monitor.clone());
            inner.frame_seq = frame_seq_out;
            inner.caption = format!("Looking at {}", if fg.title.is_empty() { fg.process.clone() } else { fg.title.clone() });
            (inner.seq, inner.stop_requested)
        };

        Ok(json!({
            "seq": seq,
            "app": { "title": fg.title, "process": fg.process, "pid": fg.pid, "windowId": fg.hwnd as u64 },
            "screen": monitor,
            "listing": listing,
            "elements": walk.elements.len(),
            "truncated": walk.truncated,
            "focused": walk.focused,
            "cursor": { "x": cursor.0, "y": cursor.1 },
            "locked": false,
            "secureDesktop": false,
            "stopRequested": stop,
            "takeover": false,
            "screenshot": frame_payload,
        }))
    }

    /// After an action: a full observation, or just a glance when that's all the caller needs.
    fn look(&self, opts: &ObserveOpts) -> Result<Value, String> {
        if opts.light && !opts.screenshot {
            if let Some(seen) = self.glance() {
                return Ok(seen);
            }
        }
        self.observe(opts.screenshot, opts.max_edge.unwrap_or(1280), opts.quality.unwrap_or(70))
    }

    /// The window in front and the focused control, without listing the window. None when that
    /// can't be told quickly and surely, so the caller takes a full look instead.
    fn glance(&self) -> Option<Value> {
        if platform::secure_desktop() {
            return None;
        }
        let fg = self.work_window()?;
        let focused = platform::focused().ok()?;
        let cursor = platform::cursor_pos().unwrap_or((0, 0));
        let mut inner = self.inner.lock().unwrap();
        let monitor = inner.active_monitor.clone()?;
        // Numbers from another window's listing must not be clickable in this one.
        if inner.elements_window != fg.hwnd {
            inner.elements.clear();
        }
        Some(json!({
            "seq": inner.seq,
            "app": { "title": fg.title, "process": fg.process, "pid": fg.pid, "windowId": fg.hwnd as u64 },
            "screen": monitor,
            "listing": "",
            "elements": inner.elements.len(),
            "truncated": false,
            "focused": focused,
            "cursor": { "x": cursor.0, "y": cursor.1 },
            "locked": false,
            "secureDesktop": false,
            "stopRequested": inner.stop_requested,
            "takeover": false,
            "screenshot": Value::Null,
            "light": true,
        }))
    }

    /// A screenshot only (no UI Automation walk): the fast path for live mode's frame stream.
    pub fn frame(&self, max_edge: u32, quality: u8) -> Result<Value, String> {
        if !platform::SUPPORTED {
            return Err("Computer use isn't supported on this system.".into());
        }
        if platform::secure_desktop() {
            return Err("The screen is locked or a security prompt is showing.".into());
        }
        let fg = self.work_window();
        let cursor = platform::cursor_pos().unwrap_or((0, 0));
        let focus_point = match &fg {
            Some(f) if f.rect.2 - f.rect.0 > 40 && f.rect.3 - f.rect.1 > 40 => ((f.rect.0 + f.rect.2) / 2, (f.rect.1 + f.rect.3) / 2),
            _ => cursor,
        };
        let (monitor, img) = capture_screen(focus_point, true)?;
        let img = img.ok_or("Screen capture returned no image.")?;
        let (jpeg, width, height) = encode_frame(&img, max_edge.max(320), quality.max(20));
        let mut inner = self.inner.lock().unwrap();
        inner.frame_seq += 1;
        let seq = inner.frame_seq;
        inner.frame = Some(Frame {
            seq,
            jpeg: jpeg.clone(),
            width,
            height,
            origin_x: monitor.x,
            origin_y: monitor.y,
            screen_width: monitor.width,
            screen_height: monitor.height,
        });
        inner.active_monitor = Some(monitor.clone());
        let stop = inner.stop_requested;
        drop(inner);
        Ok(json!({
            "seq": seq,
            "jpeg": jpeg,
            "width": width,
            "height": height,
            "originX": monitor.x,
            "originY": monitor.y,
            "screenWidth": monitor.width,
            "screenHeight": monitor.height,
            "scale": width as f32 / monitor.width.max(1) as f32,
            "stopRequested": stop,
            "takeover": false,
        }))
    }

    pub fn act(&self, req: Value) -> Result<Value, String> {
        if !platform::SUPPORTED {
            return Err("Computer use isn't supported on this system.".into());
        }
        let ar: ActRequest = serde_json::from_value(req).map_err(|e| format!("Bad action: {e}"))?;
        {
            let inner = self.inner.lock().unwrap();
            if !inner.armed {
                return Err("Computer use isn't active. Turn it on in Settings → Computer.".into());
            }
            if inner.stop_requested {
                return Err("Stopped by the user.".into());
            }
        }
        let opts = ar.observe.clone().unwrap_or_default();

        // Annotations and waits don't send input.
        match &ar.action {
            Action::Annotate { marks } => {
                let status = self.add_annotations(marks)?;
                self.caption(&status);
                let observation = self.look(&opts)?;
                return Ok(json!({ "status": status, "observation": observation }));
            }
            Action::Wait { ms } => {
                let ms = (*ms).min(30_000);
                std::thread::sleep(Duration::from_millis(ms));
                let observation = self.look(&opts)?;
                return Ok(json!({ "status": format!("Waited {ms} ms."), "observation": observation }));
            }
            _ => {}
        }

        let injecting = !matches!(ar.action, Action::Focus { .. } | Action::OpenApp { .. });
        self.ensure_control()?;
        if injecting {
            self.refocus_work_window()?;
            self.ensure_control()?;
        }
        {
            let mut inner = self.inner.lock().unwrap();
            if inner.busy {
                return Err("Another computer action is in progress. Observe before continuing.".into());
            }
            inner.busy = true;
        }
        let result = self.execute(&ar.action);
        {
            let mut inner = self.inner.lock().unwrap();
            inner.busy = false;
            if let Ok((status, target)) = &result {
                inner.caption = status.clone();
                if let Some(t) = target {
                    inner.cursor_target = Some(*t);
                }
            }
        }
        let (status, _) = result?;
        self.push_event("caption", Some(json!({ "text": status })));
        if injecting {
            std::thread::sleep(SETTLE);
        }
        let observation = self.look(&opts)?;
        Ok(json!({ "status": status, "observation": observation }))
    }

    fn element_at(&self, index: u32) -> Result<Element, String> {
        let inner = self.inner.lock().unwrap();
        let i = index.saturating_sub(1) as usize;
        inner
            .elements
            .get(i)
            .cloned()
            .ok_or_else(|| format!("Element {index} isn't in the latest listing (it has {} elements). Call computer_observe and use a number from the new listing.", inner.elements.len()))
    }

    fn ensure_control(&self) -> Result<(), String> {
        let inner = self.inner.lock().unwrap();
        if !inner.armed || inner.stop_requested {
            return Err("Computer use stopped.".into());
        }
        if platform::secure_desktop() {
            return Err("Screen locked or security prompt active. Ask the user to handle it.".into());
        }
        Ok(())
    }

    fn execute(&self, action: &Action) -> Result<(String, Option<(i32, i32)>), String> {
        match action {
            Action::Click { element, x, y, button, count } => {
                let (tx, ty, label) = if let Some(idx) = element {
                    let el = self.element_at(*idx)?;
                    (el.cx, el.cy, format!("{} \"{}\"", el.role, el.name))
                } else {
                    match (x, y) {
                        (Some(x), Some(y)) => (*x, *y, format!("({x}, {y})")),
                        _ => return Err("Pass element, or both x and y.".into()),
                    }
                };
                let button = button.as_deref().unwrap_or("left");
                let count = count.unwrap_or(1).clamp(1, 3);
                let status = platform::click(tx, ty, button, count)?;
                Ok((format!("{status} {label} at ({tx}, {ty})"), Some((tx, ty))))
            }
            Action::Type { text, secret } => {
                if text.is_empty() {
                    return Err("Nothing to type.".into());
                }
                // The focus may have reached a password field after the app last looked, and then its
                // check that the user gave this text hasn't run.
                if !*secret && platform::focused().ok().flatten().is_some_and(|f| f.is_password) {
                    return Err("The focus is in a password field now. Observe the screen, then type again.".into());
                }
                platform::type_text(text)?;
                if *secret {
                    return Ok(("Typed the password or code".into(), None));
                }
                let preview: String = text.chars().take(40).collect();
                Ok((format!("Typed {:?}{}", preview, if text.chars().count() > 40 { "…" } else { "" }), None))
            }
            Action::Key { combo } => {
                platform::press_combo(combo)?;
                Ok((format!("Pressed {combo}"), None))
            }
            Action::Scroll { x, y, dy, dx } => {
                let status = platform::scroll(*x, *y, dy.unwrap_or(0), dx.unwrap_or(0))?;
                Ok((status, x.zip(*y)))
            }
            Action::Drag { x1, y1, x2, y2, ms } => {
                platform::drag(*x1, *y1, *x2, *y2, ms.unwrap_or(350))?;
                Ok((format!("Dragged from ({x1}, {y1}) to ({x2}, {y2})"), Some((*x2, *y2))))
            }
            Action::Focus { window_id, title, pid } => {
                let status = platform::focus_window(*window_id, title.as_deref(), *pid)?;
                Ok((status, None))
            }
            Action::OpenApp { app } => {
                let status = platform::open_app(app, || self.ensure_control())?;
                Ok((status, None))
            }
            Action::Wait { .. } | Action::Annotate { .. } => unreachable!(),
        }
    }

    fn add_annotations(&self, marks: &[Mark]) -> Result<String, String> {
        let mut inner = self.inner.lock().unwrap();
        if marks.is_empty() {
            return Err("Pass at least one mark.".into());
        }
        let now = Instant::now();
        for mark in marks {
            let shape = mark.shape.clone().unwrap_or_else(|| "circle".into());
            let shape = match shape.as_str() {
                "circle" | "box" | "arrow" | "label" => shape,
                other => return Err(format!("Unknown mark shape \"{other}\" (circle, box, arrow or label).")),
            };
            let element = mark.element.map(|i| self.element_at_locked(&inner, i)).transpose()?;
            let (mut x, mut y) = (mark.x, mark.y);
            let mut w = mark.w.unwrap_or(0.0);
            let mut h = mark.h.unwrap_or(0.0);
            if let Some(el) = &element {
                if x.is_none() && y.is_none() {
                    x = Some(el.cx as f64);
                    y = Some(el.cy as f64);
                }
                if w == 0.0 && h == 0.0 {
                    w = 96.0;
                    h = 64.0;
                }
            }
            let (x, y) = match (x, y) {
                (Some(x), Some(y)) => (x, y),
                _ => return Err("Each mark needs an element, or x and y.".into()),
            };
            let annotation = match shape.as_str() {
                "arrow" => {
                    let (x2, y2) = (mark.x2.ok_or("An arrow mark needs x2 and y2.")?, mark.y2.ok_or("An arrow mark needs x2 and y2.")?);
                    Annotation { id: 0, shape, x, y, w: x2 - x, h: y2 - y, text: mark.text.clone() }
                }
                "label" => Annotation { id: 0, shape, x, y, w: 0.0, h: 0.0, text: mark.text.clone() },
                _ => {
                    let w = if w > 0.0 { w } else { 64.0 };
                    let h = if h > 0.0 { h } else { w };
                    Annotation { id: 0, shape, x: x - w / 2.0, y: y - h / 2.0, w, h, text: mark.text.clone() }
                }
            };
            let ms = mark.duration_ms.unwrap_or(5000).clamp(500, 60_000);
            inner.annotation_seq += 1;
            let id = inner.annotation_seq;
            let mut a = annotation;
            a.id = id;
            inner.annotations.push((id, a, now + Duration::from_millis(ms)));
        }
        Ok(format!("Marked {} spot{} on screen.", marks.len(), if marks.len() == 1 { "" } else { "s" }))
    }

    fn element_at_locked(&self, inner: &Inner, index: u32) -> Result<Element, String> {
        inner
            .elements
            .get(index.saturating_sub(1) as usize)
            .cloned()
            .ok_or_else(|| format!("Element {index} isn't in the latest listing. Call computer_observe first."))
    }
}

type Rect = (i32, i32, i32, i32);

/// Whether an element only repeats the control it sits in: a button's own label or icon, listed
/// again as a Text or Image of the same name. `kept` is what's listed so far, parents first.
#[cfg_attr(not(windows), allow(dead_code))]
fn repeats_parent(kept: &[(String, String, Rect)], role: &str, name: &str, rect: Rect) -> bool {
    if !matches!(role, "Text" | "Image") {
        return false;
    }
    if name.is_empty() {
        return role == "Text";
    }
    kept.iter().rev().take(8).any(|(r, n, p)| {
        matches!(
            r.as_str(),
            "Button" | "CheckBox" | "RadioButton" | "Hyperlink" | "ListItem" | "MenuItem" | "TabItem" | "SplitButton" | "TreeItem" | "DataItem"
        ) && n == name
            && p.0 <= rect.0
            && p.1 <= rect.1
            && p.2 >= rect.2
            && p.3 >= rect.3
    })
}

fn quote(s: &str) -> String {
    let clipped: String = s.chars().take(MAX_NAME).collect();
    format!("{:?}", clipped)
}

/// Captures the monitor under `focus` (falling back to the primary) when a screenshot is wanted,
/// and always returns that monitor's geometry and the virtual desktop bounds.
fn capture_screen(focus: (i32, i32), want_image: bool) -> Result<(MonitorInfo, Option<image::RgbaImage>), String> {
    let monitors = xcap::Monitor::all().map_err(|e| format!("Couldn't list displays: {e}"))?;
    if monitors.is_empty() {
        return Err("No display was found.".into());
    }
    let mut info = MonitorInfo { monitors: monitors.len(), ..Default::default() };
    let mut chosen: Option<&xcap::Monitor> = None;
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (i32::MAX, i32::MAX, i32::MIN, i32::MIN);
    let mut primary: Option<&xcap::Monitor> = None;
    for m in &monitors {
        let (x, y) = (m.x().unwrap_or(0), m.y().unwrap_or(0));
        let (w, h) = (m.width().unwrap_or(0), m.height().unwrap_or(0));
        min_x = min_x.min(x);
        min_y = min_y.min(y);
        max_x = max_x.max(x + w as i32);
        max_y = max_y.max(y + h as i32);
        if m.is_primary().unwrap_or(false) {
            primary = Some(m);
        }
        if focus.0 >= x && focus.0 < x + w as i32 && focus.1 >= y && focus.1 < y + h as i32 {
            chosen = Some(m);
        }
    }
    let m = chosen.or(primary).unwrap_or(&monitors[0]);
    info.x = m.x().unwrap_or(0);
    info.y = m.y().unwrap_or(0);
    info.width = m.width().unwrap_or(0);
    info.height = m.height().unwrap_or(0);
    info.scale = m.scale_factor().unwrap_or(1.0);
    info.virt_x = min_x;
    info.virt_y = min_y;
    info.virt_width = max_x - min_x;
    info.virt_height = max_y - min_y;
    let img = if want_image {
        #[cfg(windows)]
        {
            Some(platform::capture(info.x, info.y, info.width, info.height)?)
        }
        #[cfg(target_os = "macos")]
        {
            // Without Screen Recording, xcap's capture would return a wallpaper-only image or fail
            // with an opaque error; say what the user has to turn on instead.
            platform::ensure_capture_allowed()?;
            Some(m.capture_image().map_err(|e| format!("Screen capture failed: {e}"))?)
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            Some(m.capture_image().map_err(|e| format!("Screen capture failed: {e}"))?)
        }
    } else {
        None
    };
    Ok((info, img))
}

/// Resizes to `max_edge` and encodes JPEG. Returns (base64, width, height).
fn encode_frame(img: &image::RgbaImage, max_edge: u32, quality: u8) -> (String, u32, u32) {
    let t = Instant::now();
    let (w, h) = (img.width(), img.height());
    let scale = (max_edge as f32 / w.max(h) as f32).min(1.0);
    let (nw, nh) = (((w as f32) * scale).round().max(1.0) as u32, ((h as f32) * scale).round().max(1.0) as u32);
    let rgb = downscale_rgb(img, nw, nh);
    let t_resize = t.elapsed().as_millis();
    let mut buf = Vec::new();
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, quality.clamp(20, 95));
    let _ = enc.encode(&rgb, nw, nh, image::ExtendedColorType::Rgb8);
    let t_jpeg = t.elapsed().as_millis();
    let out = base64::engine::general_purpose::STANDARD.encode(&buf);
    if std::env::var_os("CLANKER_COMPUTER_TIMING").is_some() {
        eprintln!("encode: downscale {t_resize} ms, jpeg {} ms, base64 {} ms", t_jpeg - t_resize, t.elapsed().as_millis() - t_jpeg);
    }
    (out, nw, nh)
}

/// Box-filter downscale from RGBA to interleaved RGB in one pass. Ours because the image crate's
/// resize is slow in dev builds and we want only RGB out.
fn downscale_rgb(img: &image::RgbaImage, nw: u32, nh: u32) -> Vec<u8> {
    let (sw, sh) = (img.width(), img.height());
    let src = img.as_raw();
    let mut out = vec![0u8; (nw as usize) * (nh as usize) * 3];
    let fx = sw as f32 / nw as f32;
    let fy = sh as f32 / nh as f32;
    for y in 0..nh {
        let y0 = ((y as f32 * fy) as u32).min(sh - 1);
        let y1 = ((((y + 1) as f32 * fy).ceil() as u32).max(y0 + 1)).min(sh);
        for x in 0..nw {
            let x0 = ((x as f32 * fx) as u32).min(sw - 1);
            let x1 = ((((x + 1) as f32 * fx).ceil() as u32).max(x0 + 1)).min(sw);
            let (mut r, mut g, mut b, mut n) = (0u32, 0u32, 0u32, 0u32);
            for yy in y0..y1 {
                let row = (yy * sw) as usize * 4;
                for xx in x0..x1 {
                    let i = row + xx as usize * 4;
                    r += src[i] as u32;
                    g += src[i + 1] as u32;
                    b += src[i + 2] as u32;
                    n += 1;
                }
            }
            let o = ((y * nw + x) * 3) as usize;
            out[o] = (r / n) as u8;
            out[o + 1] = (g / n) as u8;
            out[o + 2] = (b / n) as u8;
        }
    }
    out
}

// ---- Platform implementation (Windows) ---------------------------------------------------------

#[cfg(target_os = "macos")]
#[path = "computer_mac.rs"]
mod platform;

#[cfg(windows)]
mod platform {
    use std::ffi::c_void;
    use std::sync::mpsc::Sender;
    use std::time::{Duration, Instant};

    use enigo::{Axis, Button, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings};
    use uiautomation::types::Handle as UiaHandle;
    use uiautomation::{UIAutomation, UIElement};
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT};
    use windows::Win32::System::StationsAndDesktops::{CloseDesktop, OpenInputDesktop, DESKTOP_ACCESS_FLAGS, DESKTOP_CONTROL_FLAGS};
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, EnumWindows, GetForegroundWindow, GetWindow, GetWindowLongPtrW, GetWindowRect, GetWindowTextLengthW,
        GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, SetForegroundWindow, ShowWindow, GWL_EXSTYLE,
        GW_OWNER, SW_RESTORE,
    };
    use windows::core::{BOOL, PWSTR};

    use super::{Element, FocusedInfo};

    pub const SUPPORTED: bool = true;

    fn ensure_dpi_aware() {
        // Per-monitor DPI awareness makes UIA rectangles, cursor positions and captures all agree.
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(|| {
            let _ = enigo::set_dpi_awareness();
        });
    }

    pub fn secure_desktop() -> bool {
        unsafe {
            match OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_ACCESS_FLAGS(0x0100)) {
                Ok(desk) => {
                    let _ = CloseDesktop(desk);
                    false
                }
                Err(_) => true,
            }
        }
    }

    pub fn cursor_pos() -> Option<(i32, i32)> {
        ensure_dpi_aware();
        Enigo::new(&Settings::default()).ok().and_then(|e| e.location().ok())
    }

    #[derive(Clone)]
    pub struct WinInfo {
        pub hwnd: isize,
        pub title: String,
        pub pid: u32,
        pub process: String,
        pub rect: (i32, i32, i32, i32),
    }

    fn window_text(hwnd: HWND) -> String {
        unsafe {
            let len = GetWindowTextLengthW(hwnd);
            if len <= 0 {
                return String::new();
            }
            let mut buf = vec![0u16; (len + 1) as usize];
            let n = GetWindowTextW(hwnd, &mut buf);
            String::from_utf16_lossy(&buf[..n.max(0) as usize]).trim().to_string()
        }
    }

    fn process_name(pid: u32) -> String {
        unsafe {
            let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return String::new();
            };
            let mut buf = [0u16; 512];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(handle, PROCESS_NAME_FORMAT(0), PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
            let _ = CloseHandle(handle);
            if !ok {
                return String::new();
            }
            let path = String::from_utf16_lossy(&buf[..len as usize]);
            path.rsplit(['\\', '/']).next().unwrap_or("").to_string()
        }
    }

    fn info_for(hwnd: HWND) -> Option<WinInfo> {
        if hwnd.0.is_null() {
            return None;
        }
        let title = window_text(hwnd);
        let mut pid = 0u32;
        unsafe {
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
        }
        let mut r = RECT::default();
        unsafe {
            let _ = GetWindowRect(hwnd, &mut r);
        }
        Some(WinInfo {
            hwnd: hwnd.0 as isize,
            title,
            pid,
            process: process_name(pid),
            rect: (r.left, r.top, r.right, r.bottom),
        })
    }

    /// A window still on screen (exists, visible, not minimized), for going back to it.
    pub fn window_info(hwnd: isize) -> Option<WinInfo> {
        ensure_dpi_aware();
        let h = HWND(hwnd as *mut c_void);
        unsafe {
            if !IsWindow(Some(h)).as_bool() || !IsWindowVisible(h).as_bool() || IsIconic(h).as_bool() {
                return None;
            }
        }
        info_for(h)
    }

    pub fn foreground() -> Result<WinInfo, String> {
        ensure_dpi_aware();
        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd.0.is_null() {
            return Err("No foreground window.".into());
        }
        // Lock screen and secure prompts sit on another desktop; report them by their window.
        info_for(hwnd).ok_or_else(|| "No foreground window.".into())
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let out = &mut *(lparam.0 as *mut Vec<WinInfo>);
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let app_window = ex & 0x40000 != 0;
        if ex & 0x80 != 0 && !app_window {
            return BOOL(1);
        }
        let owner = GetWindow(hwnd, GW_OWNER).unwrap_or_default();
        if !owner.0.is_null() && !app_window {
            return BOOL(1);
        }
        if let Some(info) = info_for(hwnd) {
            // Minimized windows can have a tiny off-screen rectangle (Excel was 158x26).
            // Keep them available for restore and reuse, even when the size filter fails.
            let normal_size = info.rect.2 - info.rect.0 >= 80 && info.rect.3 - info.rect.1 >= 60;
            if !info.title.is_empty() && (IsIconic(hwnd).as_bool() || normal_size) {
                out.push(info);
            }
        }
        BOOL(1)
    }

    pub fn list_windows() -> Vec<WinInfo> {
        ensure_dpi_aware();
        let mut out: Vec<WinInfo> = Vec::new();
        unsafe {
            let _ = EnumWindows(Some(enum_proc), LPARAM(&mut out as *mut Vec<WinInfo> as isize));
        }
        out
    }

    pub fn focus_window(window_id: Option<u64>, title: Option<&str>, pid: Option<u32>) -> Result<String, String> {
        ensure_dpi_aware();
        let windows = list_windows();
        let found = if let Some(id) = window_id {
            windows.iter().find(|w| w.hwnd as u64 == id).cloned()
        } else if let Some(title) = title {
            let needle = title.to_lowercase();
            windows
                .iter()
                .find(|w| w.title.to_lowercase() == needle)
                .or_else(|| windows.iter().find(|w| w.title.to_lowercase().contains(&needle)))
                .cloned()
        } else if let Some(pid) = pid {
            windows.iter().find(|w| w.pid == pid).cloned()
        } else {
            None
        };
        let Some(win) = found else {
            let names: Vec<String> = windows.iter().take(15).map(|w| format!("{:?} (pid {})", w.title, w.pid)).collect();
            return Err(format!("No matching window. Open windows: {}", names.join(", ")));
        };
        focus_hwnd(win.hwnd)?;
        Ok(format!("Focused window {:?} ({})", win.title, if win.process.is_empty() { "unknown" } else { &win.process }))
    }

    /// Brings a window to the front (restoring it if minimized) and waits a moment for it to settle.
    pub fn focus_hwnd(hwnd: isize) -> Result<(), String> {
        unsafe {
            let hwnd = HWND(hwnd as *mut c_void);
            if GetForegroundWindow() == hwnd && !IsIconic(hwnd).as_bool() {
                return Ok(());
            }
            if IsIconic(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_RESTORE);
            }
            let fg = GetForegroundWindow();
            let fg_thread = GetWindowThreadProcessId(fg, None);
            let me = GetCurrentThreadId();
            let _ = AttachThreadInput(me, fg_thread, true);
            let _ = SetForegroundWindow(hwnd);
            let _ = BringWindowToTop(hwnd);
            let _ = AttachThreadInput(me, fg_thread, false);
        }
        let start = Instant::now();
        while start.elapsed() < Duration::from_millis(500) {
            if unsafe { GetForegroundWindow().0 as isize } == hwnd {
                // It's in front; let it take the keyboard focus too.
                std::thread::sleep(Duration::from_millis(30));
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        Err("Windows did not bring the window to the front. List windows and check for a dialog. Do not launch another copy.".into())
    }

    /// Opens an app, document or link the way the Run box does, without its error dialogs.
    /// (Going through PowerShell's Start-Process took a second or more for PowerShell alone.)
    fn launch(target: &str) -> Result<(), String> {
        use windows::core::PCWSTR;
        use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
        use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW};
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let file: Vec<u16> = target.encode_utf16().chain(Some(0)).collect();
        // On a thread of its own, since shell extensions want COM set up their way.
        std::thread::spawn(move || unsafe {
            let com = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
            let mut info = SHELLEXECUTEINFOW {
                cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
                fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
                lpFile: PCWSTR(file.as_ptr()),
                nShow: SW_SHOWNORMAL.0,
                ..Default::default()
            };
            let opened = ShellExecuteExW(&mut info).map_err(|e| e.message());
            if com.is_ok() {
                CoUninitialize();
            }
            opened
        })
        .join()
        .unwrap_or_else(|_| Err("the launch failed".into()))
    }

    pub fn open_app(app: &str, check: impl Fn() -> Result<(), String>) -> Result<String, String> {
        let app = app.trim();
        if app.is_empty() {
            return Err("Name an app to open.".into());
        }
        let exe = super::executable_name(app);
        let find = || {
            let name = exe.as_ref()?;
            list_windows().into_iter().find(|w| w.process.eq_ignore_ascii_case(name))
        };
        if let Some(win) = find() {
            check()?;
            focus_hwnd(win.hwnd)?;
            return Ok(format!("Focused existing window {:?}", win.title));
        }
        check()?;
        let own = std::process::id();
        let known: std::collections::HashSet<isize> = list_windows().into_iter().map(|w| w.hwnd).collect();
        let front_before = foreground().map(|w| w.hwnd).unwrap_or(0);
        launch(app).map_err(|e| format!("Windows couldn't open \"{app}\": {e} Check the app's name or path."))?;
        // The app's window by its program's name. Some apps show theirs under another program
        // (Calculator), so a new window that came to the front counts too; for a document or link,
        // so does an existing one that did.
        let find_opened = || {
            find().or_else(|| foreground().ok().filter(|w| w.pid != own && w.hwnd != front_before && !w.title.is_empty() && (exe.is_none() || !known.contains(&w.hwnd))))
        };
        // A splash screen can be replaced between enumeration and activation. Wait for
        // a stable handle and re-enumerate on failure, without launching again.
        let start = Instant::now();
        let limit = Duration::from_secs(if exe.is_some() { 5 } else { 2 });
        let mut candidate: Option<(isize, Instant)> = None;
        let mut failed = None;
        while start.elapsed() < limit {
            std::thread::sleep(Duration::from_millis(40));
            check()?;
            let Some(win) = find_opened() else {
                candidate = None;
                continue;
            };
            let since = match candidate {
                Some((hwnd, since)) if hwnd == win.hwnd => since,
                _ => {
                    candidate = Some((win.hwnd, Instant::now()));
                    continue;
                }
            };
            if since.elapsed() < Duration::from_millis(160) || failed == Some(win.hwnd) {
                continue;
            }
            check()?;
            if focus_hwnd(win.hwnd).is_err() {
                failed = Some(win.hwnd);
                continue;
            }
            std::thread::sleep(Duration::from_millis(100));
            check()?;
            if foreground().is_ok_and(|fg| fg.hwnd == win.hwnd) {
                return Ok(format!("Opened {app} and focused {:?}", win.title));
            }
        }
        Ok(format!("Launch requested for {app}. Foreground unverified. List windows and focus the target instead of opening it again."))
    }

    fn enigo() -> Result<Enigo, String> {
        ensure_dpi_aware();
        // Our own injected input carries this marker in dwExtraInfo.
        let settings = Settings { windows_dw_extra_info: Some(OWN_INPUT), release_keys_when_dropped: true, ..Default::default() };
        Enigo::new(&settings).map_err(|e| format!("Couldn't start input control: {e}"))
    }

    fn io_err(e: impl std::fmt::Display) -> String {
        format!("Input failed: {e}")
    }

    pub fn click(x: i32, y: i32, button: &str, count: u8) -> Result<String, String> {
        let mut e = enigo()?;
        e.move_mouse(x, y, Coordinate::Abs).map_err(io_err)?;
        std::thread::sleep(Duration::from_millis(25));
        let b = match button {
            "right" => Button::Right,
            "middle" => Button::Middle,
            _ => Button::Left,
        };
        for i in 0..count.max(1) {
            if i > 0 {
                std::thread::sleep(Duration::from_millis(70));
            }
            e.button(b, Direction::Click).map_err(io_err)?;
        }
        let n = count.max(1);
        Ok(match (button, n) {
            ("right", _) => "Right-clicked".into(),
            ("middle", _) => "Middle-clicked".into(),
            (_, 1) => "Clicked".into(),
            (_, 2) => "Double-clicked".into(),
            _ => format!("Clicked {n} times"),
        })
    }

    pub fn type_text(text: &str) -> Result<(), String> {
        let mut e = enigo()?;
        let mut seg = String::new();
        let flush = |e: &mut Enigo, seg: &mut String| -> Result<(), String> {
            if !seg.is_empty() {
                e.text(seg).map_err(io_err)?;
                seg.clear();
            }
            Ok(())
        };
        for ch in text.chars() {
            match ch {
                '\n' => {
                    flush(&mut e, &mut seg)?;
                    e.key(Key::Return, Direction::Click).map_err(io_err)?;
                }
                '\t' => {
                    flush(&mut e, &mut seg)?;
                    e.key(Key::Tab, Direction::Click).map_err(io_err)?;
                }
                '\r' => {}
                c => seg.push(c),
            }
        }
        flush(&mut e, &mut seg)?;
        Ok(())
    }

    fn parse_key(name: &str) -> Result<Key, String> {
        let n = name.trim().to_ascii_lowercase();
        Ok(match n.as_str() {
            "ctrl" | "control" => Key::Control,
            "shift" => Key::Shift,
            "alt" | "option" => Key::Alt,
            "win" | "meta" | "cmd" | "command" | "super" => Key::Meta,
            "enter" | "return" => Key::Return,
            "tab" => Key::Tab,
            "esc" | "escape" => Key::Escape,
            "space" => Key::Space,
            "backspace" => Key::Backspace,
            "delete" | "del" => Key::Delete,
            "insert" | "ins" => Key::Insert,
            "home" => Key::Home,
            "end" => Key::End,
            "up" | "arrowup" => Key::UpArrow,
            "down" | "arrowdown" => Key::DownArrow,
            "left" | "arrowleft" => Key::LeftArrow,
            "right" | "arrowright" => Key::RightArrow,
            "pageup" | "pgup" => Key::PageUp,
            "pagedown" | "pgdn" => Key::PageDown,
            "printscreen" | "prtsc" => Key::PrintScr,
            "f1" => Key::F1,
            "f2" => Key::F2,
            "f3" => Key::F3,
            "f4" => Key::F4,
            "f5" => Key::F5,
            "f6" => Key::F6,
            "f7" => Key::F7,
            "f8" => Key::F8,
            "f9" => Key::F9,
            "f10" => Key::F10,
            "f11" => Key::F11,
            "f12" => Key::F12,
            _ => {
                let mut chars = name.trim().chars();
                match (chars.next(), chars.next()) {
                    (Some(c), None) => Key::Unicode(c.to_ascii_lowercase()),
                    _ => return Err(format!("Unknown key \"{name}\". Use names like ctrl, shift, alt, enter, tab, esc, f5, or a single letter.")),
                }
            }
        })
    }

    pub fn press_combo(combo: &str) -> Result<(), String> {
        let parts: Vec<&str> = combo.split('+').map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
        if parts.is_empty() {
            return Err("Empty key combination.".into());
        }
        let mut keys = Vec::new();
        for p in &parts {
            keys.push(parse_key(p)?);
        }
        let mut e = enigo()?;
        let (main, mods) = keys.split_last().unwrap();
        for k in mods {
            e.key(k.clone(), Direction::Press).map_err(io_err)?;
        }
        e.key(main.clone(), Direction::Click).map_err(io_err)?;
        for k in mods.iter().rev() {
            e.key(k.clone(), Direction::Release).map_err(io_err)?;
        }
        Ok(())
    }

    pub fn scroll(x: Option<i32>, y: Option<i32>, dy: i32, dx: i32) -> Result<String, String> {
        let mut e = enigo()?;
        if let (Some(x), Some(y)) = (x, y) {
            e.move_mouse(x, y, Coordinate::Abs).map_err(io_err)?;
            std::thread::sleep(Duration::from_millis(20));
        }
        if dy != 0 {
            e.scroll(dy, Axis::Vertical).map_err(io_err)?;
        }
        if dx != 0 {
            e.scroll(dx, Axis::Horizontal).map_err(io_err)?;
        }
        Ok(format!("Scrolled {} (dy {dy}, dx {dx})", if dy > 0 { "up" } else if dy < 0 { "down" } else { "sideways" }))
    }

    pub fn drag(x1: i32, y1: i32, x2: i32, y2: i32, ms: u64) -> Result<(), String> {
        let mut e = enigo()?;
        e.move_mouse(x1, y1, Coordinate::Abs).map_err(io_err)?;
        std::thread::sleep(Duration::from_millis(30));
        e.button(Button::Left, Direction::Press).map_err(io_err)?;
        let steps = (ms / 16).clamp(4, 120);
        for i in 1..=steps {
            let t = i as f64 / steps as f64;
            let x = x1 + ((x2 - x1) as f64 * t).round() as i32;
            let y = y1 + ((y2 - y1) as f64 * t).round() as i32;
            e.move_mouse(x, y, Coordinate::Abs).map_err(io_err)?;
            std::thread::sleep(Duration::from_millis((ms / steps).max(1)));
        }
        e.button(Button::Left, Direction::Release).map_err(io_err)?;
        Ok(())
    }

    /// GDI BitBlt of a monitor's rectangle (virtual-screen coordinates). Fast and dependable on
    /// Windows, about 10-30 ms for a 1080p screen, and captures layered windows too.
    pub fn capture(x: i32, y: i32, w: u32, h: u32) -> Result<image::RgbaImage, String> {
        use windows::Win32::Graphics::Gdi::{
            BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER,
            BI_RGB, CAPTUREBLT, DIB_RGB_COLORS, HGDIOBJ, SRCCOPY,
        };
        if w == 0 || h == 0 {
            return Err("The monitor has no size.".into());
        }
        unsafe {
            let screen_dc = GetDC(None);
            if screen_dc.0.is_null() {
                return Err("Couldn't get the screen device context.".into());
            }
            let mem_dc = CreateCompatibleDC(Some(screen_dc));
            let bmp = CreateCompatibleBitmap(screen_dc, w as i32, h as i32);
            if mem_dc.0.is_null() || bmp.0.is_null() {
                let _ = DeleteDC(mem_dc);
                ReleaseDC(None, screen_dc);
                return Err("Couldn't create the capture buffer.".into());
            }
            let old = SelectObject(mem_dc, HGDIOBJ(bmp.0));
            let blt = BitBlt(mem_dc, 0, 0, w as i32, h as i32, Some(screen_dc), x, y, SRCCOPY | CAPTUREBLT);
            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w as i32,
                    biHeight: -(h as i32),
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
            let lines = GetDIBits(mem_dc, bmp, 0, h, Some(buf.as_mut_ptr() as *mut std::ffi::c_void), &mut bmi, DIB_RGB_COLORS);
            SelectObject(mem_dc, old);
            let _ = DeleteObject(HGDIOBJ(bmp.0));
            let _ = DeleteDC(mem_dc);
            ReleaseDC(None, screen_dc);
            if blt.is_err() || lines == 0 {
                return Err("Screen capture failed (it may be a secure prompt or the lock screen).".into());
            }
            // GDI gives BGRA with an undefined alpha byte.
            for px in buf.chunks_exact_mut(4) {
                px.swap(0, 2);
                px[3] = 255;
            }
            image::RgbaImage::from_raw(w, h, buf).ok_or_else(|| "Screen capture buffer didn't match its size.".into())
        }
    }

    const OWN_INPUT: usize = 0x434C4E4B;
    // ---- Esc Esc to stop ------------------------------------------------------------------------

    static ESC_STOP: std::sync::OnceLock<std::sync::Weak<super::Computer>> = std::sync::OnceLock::new();
    static LAST_ESC: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

    /// A low-level keyboard hook: two Esc presses within 650 ms stop a running session, wherever
    /// the keyboard focus is. Installed once, on its own message-loop thread.
    pub fn install_stop_hook(computer: std::sync::Weak<super::Computer>) {
        let _ = ESC_STOP.set(computer);
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(|| {
            let _ = std::thread::Builder::new().name("clanker-stop-hook".into()).spawn(|| unsafe {
                use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
                use windows::Win32::UI::Input::KeyboardAndMouse::VK_ESCAPE;
                use windows::Win32::UI::WindowsAndMessaging::{
                    CallNextHookEx, GetMessageW, KBDLLHOOKSTRUCT, MSG, SetWindowsHookExW,
                    WH_KEYBOARD_LL, WM_KEYDOWN, WM_SYSKEYDOWN,
                };
                unsafe extern "system" fn hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
                    if code >= 0 && matches!(wparam.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN) {
                        let kb = *(lparam.0 as *const KBDLLHOOKSTRUCT);
                        if kb.vkCode == VK_ESCAPE.0 as u32 && kb.dwExtraInfo != OWN_INPUT {
                            let now = std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .map(|d| d.as_millis() as u64)
                                .unwrap_or(0);
                            let last = LAST_ESC.swap(now, std::sync::atomic::Ordering::SeqCst);
                            if now.saturating_sub(last) < 650 {
                                LAST_ESC.store(0, std::sync::atomic::Ordering::SeqCst);
                                if let Some(computer) = ESC_STOP.get().and_then(|w| w.upgrade()) {
                                    {
                                        let inner = computer.inner.lock().unwrap();
                                        if inner.armed {
                                            drop(inner);
                                            computer.stop();
                                        }
                                    }
                                }
                            }
                        }
                    }
                    CallNextHookEx(None, code, wparam, lparam)
                }
                let Ok(_hook) = SetWindowsHookExW(WH_KEYBOARD_LL, Some(hook), None, 0) else {
                    return;
                };
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {}
            });
        });
    }

    // ---- UI Automation worker -------------------------------------------------------------------

    pub struct WalkOut {
        pub elements: Vec<Element>,
        pub focused: Option<FocusedInfo>,
        pub note: Option<String>,
        pub truncated: bool,
    }

    type Job = Box<dyn FnOnce(&UIAutomation) + Send + 'static>;

    /// How long a listing may take. UI Automation calls into the target app, and a busy or hung app
    /// can hold one for minutes; past this the session goes on with a screenshot and no listing.
    const UIA_TIMEOUT: Duration = Duration::from_secs(5);

    /// One UIAutomation instance on a dedicated thread; jobs run there in order.
    static UIA: std::sync::OnceLock<std::sync::Mutex<Sender<Job>>> = std::sync::OnceLock::new();

    fn spawn_uia_worker() -> Sender<Job> {
        let (tx, rx) = std::sync::mpsc::channel::<Job>();
        let _ = std::thread::Builder::new().name("clanker-uia".into()).spawn(move || {
            let Ok(automation) = UIAutomation::new() else {
                return;
            };
            // Ends once its sender is replaced and the queue is empty.
            while let Ok(job) = rx.recv() {
                job(&automation);
            }
        });
        tx
    }

    fn uia_sender() -> &'static std::sync::Mutex<Sender<Job>> {
        UIA.get_or_init(|| std::sync::Mutex::new(spawn_uia_worker()))
    }

    /// Runs a job on the worker and waits for its answer.
    fn on_uia<T: Send + 'static>(run: impl FnOnce(&UIAutomation) -> Result<T, String> + Send + 'static) -> Result<T, String> {
        let unavailable = || "UI Automation is unavailable.".to_string();
        let (reply_tx, reply_rx) = std::sync::mpsc::channel();
        let job: Job = Box::new(move |automation: &UIAutomation| {
            let _ = reply_tx.send(run(automation));
        });
        {
            let mut sender = uia_sender().lock().unwrap_or_else(|e| e.into_inner());
            if let Err(std::sync::mpsc::SendError(job)) = sender.send(job) {
                // The worker is gone (it couldn't start UI Automation, or panicked): start another.
                *sender = spawn_uia_worker();
                sender.send(job).map_err(|_| unavailable())?;
            }
        }
        match reply_rx.recv_timeout(UIA_TIMEOUT) {
            Ok(result) => result,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                // Leave the stuck worker to finish on its own and give later listings a fresh one,
                // so one unresponsive window doesn't hang every observation after it.
                *uia_sender().lock().unwrap_or_else(|e| e.into_inner()) = spawn_uia_worker();
                Err("the window didn't answer in time; it may be busy or not responding".into())
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => Err(unavailable()),
        }
    }

    pub fn uia_observe(hwnd: isize, _pid: u32) -> Result<WalkOut, String> {
        on_uia(move |automation| walk_window(automation, hwnd))
    }

    /// Just the control with the keyboard focus.
    pub fn focused() -> Result<Option<FocusedInfo>, String> {
        on_uia(|automation| Ok(focused_info(automation)))
    }

    fn focused_info(automation: &UIAutomation) -> Option<FocusedInfo> {
        automation.get_focused_element().ok().map(|f| FocusedInfo {
            role: f.get_control_type().map(|t| format!("{t:?}")).unwrap_or_else(|_| "Element".into()),
            name: f.get_name().unwrap_or_default().chars().take(60).collect(),
            is_password: f.is_password().unwrap_or(false),
        })
    }

    /// Control types worth listing, or any element with a non-empty name.
    fn listing_condition(automation: &UIAutomation) -> Result<uiautomation::core::UICondition, String> {
        use uiautomation::types::{ControlType, PropertyConditionFlags, UIProperty};
        use uiautomation::variants::Variant;
        let interactive = [
            ControlType::Button,
            ControlType::CheckBox,
            ControlType::RadioButton,
            ControlType::ComboBox,
            ControlType::Edit,
            ControlType::Hyperlink,
            ControlType::ListItem,
            ControlType::MenuItem,
            ControlType::TabItem,
            ControlType::SplitButton,
            ControlType::Slider,
            ControlType::Spinner,
            ControlType::TreeItem,
            ControlType::DataItem,
            ControlType::Document,
            ControlType::Text,
            ControlType::Image,
        ];
        let mut condition: Option<uiautomation::core::UICondition> = None;
        for ct in interactive {
            let v: Variant = Variant::from(ct as i32);
            let Ok(c) = automation.create_property_condition(UIProperty::ControlType, v, None) else { continue };
            condition = Some(match condition {
                Some(prev) => automation.create_or_condition(prev, c).map_err(|e| e.to_string())?,
                None => c,
            });
        }
        let empty = automation
            .create_property_condition(UIProperty::Name, Variant::from(""), Some(PropertyConditionFlags::None))
            .and_then(|c| automation.create_not_condition(c));
        let condition = match (condition, empty) {
            (Some(types), Ok(named)) => automation.create_or_condition(types, named).map_err(|e| e.to_string())?,
            (Some(types), Err(_)) => types,
            (None, Ok(named)) => named,
            (None, Err(e)) => return Err(e.to_string()),
        };
        Ok(condition)
    }

    fn walk_window(automation: &UIAutomation, hwnd: isize) -> Result<WalkOut, String> {
        use super::{MAX_ELEMENTS, MAX_NAME, DURATION_BUDGET_MS};
        let handle = UiaHandle::from(windows_uia::Win32::Foundation::HWND(hwnd as *mut c_void));
        let root = automation.element_from_handle(handle).map_err(|e| e.to_string())?;
        let focused = focused_info(automation);
        let walker = automation.get_control_view_walker().map_err(|e| e.to_string())?;
        // One cross-process round trip per batch instead of five per element.
        let cache = match automation.create_cache_request() {
            Ok(c) => {
                use uiautomation::types::UIProperty;
                for p in [UIProperty::Name, UIProperty::ControlType, UIProperty::BoundingRectangle, UIProperty::IsOffscreen, UIProperty::IsPassword] {
                    let _ = c.add_property(p);
                }
                Some(c)
            }
            Err(_) => None,
        };
        let started = Instant::now();
        let mut elements: Vec<Element> = Vec::new();
        let mut truncated = false;

        // Server-side FindAllBuildCache with a condition that keeps only named or interactive
        // elements, so the slow per-node client walk only touches what the listing can show.
        if let Some(cache) = &cache {
            if let Ok(condition) = listing_condition(automation) {
                if let Ok(found) = root.find_all_build_cache(uiautomation::types::TreeScope::Descendants, &condition, cache) {
                    // Read from what came with the query: asking each element again took as long
                    // as the query itself.
                    let mut kept: Vec<(String, String, super::Rect)> = Vec::new();
                    for el in found {
                        if elements.len() >= MAX_ELEMENTS {
                            truncated = true;
                            break;
                        }
                        let Ok(r) = el.get_cached_bounding_rectangle() else { continue };
                        let (l, t, rr, b) = (r.get_left(), r.get_top(), r.get_right(), r.get_bottom());
                        if rr - l <= 0 || b - t <= 0 || el.is_cached_offscreen().unwrap_or(false) {
                            continue;
                        }
                        let role = el.get_cached_control_type().map(|c| format!("{c:?}")).unwrap_or_else(|_| "Element".into());
                        let name = el.get_cached_name().unwrap_or_default();
                        let is_password = matches!(role.as_str(), "Edit" | "Document" | "Custom") && el.is_cached_password().unwrap_or(false);
                        let shown: String = name.trim().chars().take(MAX_NAME).collect();
                        if super::repeats_parent(&kept, &role, &shown, (l, t, rr, b)) {
                            continue;
                        }
                        kept.push((role.clone(), shown.clone(), (l, t, rr, b)));
                        elements.push(Element { cx: (l + rr) / 2, cy: (t + b) / 2, role, name: shown, is_password });
                    }
                    if std::env::var_os("CLANKER_COMPUTER_TIMING").is_some() {
                        eprintln!("uia findall: kept {}, truncated {truncated}, {} ms", elements.len(), started.elapsed().as_millis());
                    }
                    return Ok(WalkOut { elements, focused, note: None, truncated });
                }
            }
        }

        let mut stack: Vec<(UIElement, usize)> = vec![(root, 0)];
        let mut visited = 0usize;
        while let Some((el, depth)) = stack.pop() {
            if elements.len() >= MAX_ELEMENTS {
                truncated = true;
                break;
            }
            if started.elapsed().as_millis() > DURATION_BUDGET_MS {
                truncated = true;
                break;
            }
            visited += 1;
            if visited > 1600 {
                truncated = true;
                break;
            }
            if depth > 0 {
                let rect = el.get_bounding_rectangle().ok();
                let off = el.is_offscreen().unwrap_or(false);
                if let Some(r) = rect {
                    let (l, t, rr, b) = (r.get_left(), r.get_top(), r.get_right(), r.get_bottom());
                    if !off && rr - l > 0 && b - t > 0 {
                        let role = el.get_control_type().map(|c| format!("{c:?}")).unwrap_or_else(|_| "Element".into());
                        if role != "Group" && role != "Pane" || !el.get_name().unwrap_or_default().trim().is_empty() {
                            let name = el.get_name().unwrap_or_default();
                            let interactive = matches!(
                                role.as_str(),
                                "Button" | "CheckBox" | "RadioButton" | "ComboBox" | "Edit" | "Hyperlink" | "ListItem" | "MenuItem" | "TabItem" | "SplitButton" | "Slider" | "Spinner" | "TreeItem" | "DataItem" | "Document"
                            );
                            if !name.trim().is_empty() || interactive {
                                let is_password = if matches!(role.as_str(), "Edit" | "Document" | "Custom") {
                                    el.is_password().unwrap_or(false)
                                } else {
                                    false
                                };
                                // For password fields the name is useless and reading values is not attempted.
                                let shown: String = name.trim().chars().take(MAX_NAME).collect();
                                elements.push(Element { cx: (l + rr) / 2, cy: (t + b) / 2, role, name: shown, is_password });
                            }
                        }
                    }
                }
            }
            if depth < 18 {
                let first = match &cache {
                    Some(c) => walker.get_first_child_build_cache(&el, c),
                    None => walker.get_first_child(&el),
                };
                if let Ok(child) = first {
                    let mut kids = vec![child];
                    loop {
                        let next = match &cache {
                            Some(c) => walker.get_next_sibling_build_cache(kids.last().unwrap(), c),
                            None => walker.get_next_sibling(kids.last().unwrap()),
                        };
                        match next {
                            Ok(next) => kids.push(next),
                            Err(_) => break,
                        }
                        if kids.len() > 250 {
                            truncated = true;
                            break;
                        }
                    }
                    for k in kids.into_iter().rev() {
                        if stack.len() < 4000 {
                            stack.push((k, depth + 1));
                        }
                    }
                }
            }
        }
        if std::env::var_os("CLANKER_COMPUTER_TIMING").is_some() {
            eprintln!("uia walk: visited {visited}, kept {}, truncated {truncated}, cache {}, {} ms", elements.len(), cache.is_some(), started.elapsed().as_millis());
        }
        Ok(WalkOut { elements, focused, note: None, truncated })
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod platform {
    use super::{Element, FocusedInfo};
    pub const SUPPORTED: bool = false;
    pub fn install_stop_hook(_computer: std::sync::Weak<super::Computer>) {}
    pub fn secure_desktop() -> bool {
        false
    }
    pub fn cursor_pos() -> Option<(i32, i32)> {
        None
    }
    #[derive(Clone)]
    pub struct WinInfo {
        pub hwnd: isize,
        pub title: String,
        pub pid: u32,
        pub process: String,
        pub rect: (i32, i32, i32, i32),
    }
    pub fn foreground() -> Result<WinInfo, String> {
        Err("Computer use isn't supported on this system.".into())
    }
    pub fn window_info(_hwnd: isize) -> Option<WinInfo> {
        None
    }
    pub fn focus_hwnd(_hwnd: isize) -> Result<(), String> { Err("Computer use isn't supported on this system.".into()) }
    pub fn list_windows() -> Vec<WinInfo> {
        Vec::new()
    }
    pub fn focus_window(_id: Option<u64>, _title: Option<&str>, _pid: Option<u32>) -> Result<String, String> {
        Err("Computer use isn't supported on this system.".into())
    }
    pub fn open_app(_app: &str, _check: impl Fn() -> Result<(), String>) -> Result<String, String> {
        Err("Computer use isn't supported on this system.".into())
    }
    pub fn click(_x: i32, _y: i32, _button: &str, _count: u8) -> Result<String, String> {
        Err("Computer use isn't supported on this system.".into())
    }
    pub fn type_text(_text: &str) -> Result<(), String> {
        Err("Computer use isn't supported on this system.".into())
    }
    pub fn press_combo(_combo: &str) -> Result<(), String> {
        Err("Computer use isn't supported on this system.".into())
    }
    pub fn scroll(_x: Option<i32>, _y: Option<i32>, _dy: i32, _dx: i32) -> Result<String, String> {
        Err("Computer use isn't supported on this system.".into())
    }
    pub fn drag(_x1: i32, _y1: i32, _x2: i32, _y2: i32, _ms: u64) -> Result<(), String> {
        Err("Computer use isn't supported on this system.".into())
    }
    #[allow(dead_code)]
    pub fn capture(_x: i32, _y: i32, _w: u32, _h: u32) -> Result<image::RgbaImage, String> {
        Err("Computer use isn't supported on this system.".into())
    }
    pub struct WalkOut {
        pub elements: Vec<Element>,
        pub focused: Option<FocusedInfo>,
        pub note: Option<String>,
        pub truncated: bool,
    }
    pub fn focused() -> Result<Option<FocusedInfo>, String> {
        Err("Computer use isn't supported on this system.".into())
    }
    pub fn uia_observe(_hwnd: isize, _pid: u32) -> Result<WalkOut, String> {
        Err("Computer use isn't supported on this system.".into())
    }
}

#[cfg(test)]
mod computer_tests {
    use super::*;

    #[test]
    fn app_names_match_processes_without_treating_documents_as_apps() {
        for app in ["excel", "EXCEL.EXE", r"C:\Office\Excel.exe"] {
            assert_eq!(executable_name(app).as_deref(), Some("excel.exe"));
        }
        assert_eq!(executable_name("report.xlsx"), None);
    }

    #[cfg(windows)]
    #[test]
    fn explicit_stop_blocks_control_without_a_takeover() {
        let host = Computer::new();
        host.arm(true);
        assert_eq!(host.orb_state()["takeover"], false);
        host.stop();
        assert!(host.ensure_control().unwrap_err().contains("stopped"));
        host.arm(false);
    }

    #[test]
    fn a_controls_own_label_is_listed_once() {
        let kept = [("Button".to_string(), "Save".to_string(), (0, 0, 100, 40)), ("Text".to_string(), "Title".to_string(), (0, 50, 100, 90))];
        assert!(repeats_parent(&kept, "Text", "Save", (10, 10, 60, 30)));
        assert!(repeats_parent(&kept, "Image", "Save", (10, 10, 60, 30)));
        assert!(repeats_parent(&kept, "Text", "", (10, 10, 60, 30)), "text that says nothing");
        assert!(!repeats_parent(&kept, "Text", "Save", (200, 10, 260, 30)), "the same words elsewhere");
        assert!(!repeats_parent(&kept, "Text", "Title", (10, 55, 60, 80)), "not inside a control");
        assert!(!repeats_parent(&kept, "Button", "Save", (10, 10, 60, 30)), "a control is always listed");
        assert!(!repeats_parent(&kept, "Image", "", (10, 10, 60, 30)));
    }

    #[test]
    fn type_parses_with_and_without_the_secret_flag() {
        // An older app sends no `secret`; the flag only changes the caption, never what is typed.
        let with: Action = serde_json::from_value(json!({"kind":"type","text":"hunter2","secret":true})).unwrap();
        assert!(matches!(with, Action::Type { text, secret: true } if text == "hunter2"));
        let without: Action = serde_json::from_value(json!({"kind":"type","text":"hunter2"})).unwrap();
        assert!(matches!(without, Action::Type { text, secret: false } if text == "hunter2"));
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "interactive Windows test, requires one existing minimized Excel window"]
    fn reuse_minimized_excel() {
        let excel = || platform::list_windows().into_iter()
            .filter(|w| w.process.eq_ignore_ascii_case("excel.exe")).collect::<Vec<_>>();
        let before = excel();
        assert_eq!(before.len(), 1);
        let hwnd = before[0].hwnd;
        assert!(platform::window_info(hwnd).is_none(), "Minimize Excel first");
        let host = Computer::new();
        host.arm(true);
        for _ in 0..2 {
            let result = host.act(json!({"action":{"kind":"open_app","app":"excel"}}));
            let after = excel();
            assert_eq!(after.len(), 1);
            assert_eq!(after[0].hwnd, hwnd);
            match result {
                Ok(v) => {
                    eprintln!("{}: {}", v["status"], v["observation"]["app"]);
                    assert!(v["status"].as_str().unwrap().starts_with("Focused existing"));
                }
                Err(err) => {
                    eprintln!("Focus refused, retained {hwnd}: {err}");
                    assert!(err.contains("did not bring the window"));
                }
            }
        }
        host.arm(false);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "interactive Windows test, opens Excel and leaves its start window for inspection"]
    fn open_excel_twice() {
        let excel_windows = || platform::list_windows().into_iter()
            .filter(|w| w.process.eq_ignore_ascii_case("excel.exe")).collect::<Vec<_>>();
        assert!(excel_windows().is_empty(), "Run only with Excel closed");
        let host = Computer::new();
        host.arm(true);
        let open = || {
            let result = host.act(json!({"action":{"kind":"open_app","app":"excel"}}))
                .unwrap_or_else(|err| panic!("{err} Excel windows: {:?}", excel_windows().iter().map(|w| (&w.title, w.hwnd)).collect::<Vec<_>>()));
            let app = &result["observation"]["app"];
            eprintln!("{}: {app}", result["status"]);
            assert_eq!(result["observation"]["takeover"], false);
            assert_eq!(app["process"].as_str().unwrap().to_ascii_lowercase(), "excel.exe");
            assert_eq!(excel_windows().len(), 1);
            app["windowId"].as_u64().unwrap()
        };
        let first = open();
        std::thread::sleep(Duration::from_secs(2));
        assert_eq!(open(), first);
        host.arm(false);
    }
}
