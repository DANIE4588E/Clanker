//! macOS platform layer for computer use (Apple Silicon, macOS 13/14): Accessibility (AX) element
//! listings, CoreGraphics window lists and idle time, AppKit app activation, CoreGraphics mouse and
//! enigo keyboard synthetic input, and the Esc Esc stop tap.
//!
//! It offers the same interface, status strings and errors as the Windows module in `computer.rs`,
//! so the shared `Computer` logic, the local HTTP API and the TypeScript tools need no macOS
//! specifics. Coordinates are the top-left-origin global display space (points) shared by CGWindow
//! bounds, CGEvent locations and AX positions; nothing here flips or rescales them.

use std::ffi::c_void;
use std::ptr::NonNull;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use enigo::{Axis, Direction, Enigo, Key, Keyboard, Mouse, Settings};
use objc2::rc::autoreleasepool;
use objc2_application_services::{AXError, AXIsProcessTrusted, AXUIElement, AXValue, AXValueType};
use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication, NSWorkspace};
use objc2_core_foundation::{
    CFArray, CFBoolean, CFDictionary, CFMachPort, CFNumber, CFRetained, CFRunLoop, CFString, CFType, CGPoint, CGRect, CGSize,
    kCFRunLoopCommonModes,
};
use objc2_core_graphics::{
    CGDisplayBounds, CGDisplayIsAsleep, CGError, CGEvent, CGEventField, CGEventFlags, CGEventMask, CGEventSource, CGEventSourceStateID,
    CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement, CGEventTapProxy, CGEventType, CGGetActiveDisplayList, CGMainDisplayID, CGMouseButton,
    CGPreflightScreenCaptureAccess, CGSessionCopyCurrentDictionary, CGWindowListCopyWindowInfo, CGWindowListOption,
    CGRectMakeWithDictionaryRepresentation, kCGNullWindowID, kCGWindowBounds, kCGWindowLayer, kCGWindowName, kCGWindowNumber,
    kCGWindowOwnerName, kCGWindowOwnerPID,
};

use super::{Element, FocusedInfo};

pub const SUPPORTED: bool = true;

// ---- Permissions -------------------------------------------------------------------------------

/// Whether Clanker may click, type and read other apps' controls (System Settings → Privacy &
/// Security → Accessibility). Posting mouse and keyboard input needs it too: click and drag check
/// it before posting anything, Enigo asks macOS for the prompt once when the first Enigo is
/// created, and the AX walk and AX window raising simply fail without it.
pub fn accessibility_trusted() -> bool {
    // SAFETY: AXIsProcessTrusted takes no arguments and has no preconditions.
    unsafe { AXIsProcessTrusted() }
}

/// Whether Clanker may capture the screen (System Settings → Privacy & Security → Screen
/// Recording). CGPreflightScreenCaptureAccess only reports the current state; it never prompts.
pub fn screen_capture_allowed() -> bool {
    CGPreflightScreenCaptureAccess()
}

/// Fails with the actionable text observe/frame show when Screen Recording is off.
pub fn ensure_capture_allowed() -> Result<(), String> {
    if screen_capture_allowed() {
        Ok(())
    } else {
        Err("Screen Recording permission is needed. Open System Settings → Privacy & Security → Screen Recording and turn on Clanker, then try again.".into())
    }
}

// ---- Time and session state -------------------------------------------------------------------

/// Monotonic milliseconds on a process-wide origin. Never wall-clock time, so a clock change can't
/// make it jump forward or backwards; the Esc Esc double-press window is measured on it too.
fn monotonic_ms() -> u64 {
    static ORIGIN: OnceLock<Instant> = OnceLock::new();
    ORIGIN.get_or_init(Instant::now).elapsed().as_millis() as u64
}

/// True when the screen is locked, the login window is up, another user owns the console or the
/// display is asleep: the same "pause here" state the Windows module reports for the lock screen.
pub fn secure_desktop() -> bool {
    if CGDisplayIsAsleep(CGMainDisplayID()) {
        return true;
    }
    let Some(session) = CGSessionCopyCurrentDictionary() else {
        // No window server session for this process (ssh, or fast-user-switched out).
        return true;
    };
    // SAFETY: CGSessionCopyCurrentDictionary returns a session dictionary with CFString keys and
    // CFBoolean values (kCGSSessionOnConsoleKey, kCGSessionLoginDoneKey, CGSSessionScreenIsLocked).
    let session: CFRetained<CFDictionary<CFString, CFType>> = unsafe { CFRetained::cast_unchecked(session) };
    let flag = |key: &'static str| -> Option<bool> {
        let key = CFString::from_static_str(key);
        let value = session.get(&key)?;
        // The session keys are documented as CFBoolean; accept a 0/1 CFNumber too.
        if let Some(flag) = value.downcast_ref::<CFBoolean>() {
            return Some(flag.as_bool());
        }
        value.downcast_ref::<CFNumber>().and_then(|n| n.as_i64()).map(|n| n != 0)
    };
    // Absent or false OnConsole means the session doesn't own the console (or its screens sleep).
    let on_console = flag("kCGSSessionOnConsoleKey").unwrap_or(false);
    // LoginDone is present in a logged-in GUI session; only a present false locks us out.
    let login_done = flag("kCGSessionLoginDoneKey").unwrap_or(true);
    // Present only while the screens are actually locked.
    let screen_locked = flag("CGSSessionScreenIsLocked").unwrap_or(false);
    screen_locked || !on_console || !login_done
}

pub fn cursor_pos() -> Option<(i32, i32)> {
    // CGEventCreate(NULL) gives the current mouse location in the shared top-left display space.
    // (enigo's macOS location() mixes NSEvent points with display pixels, which is wrong on Retina.)
    let event = CGEvent::new(None)?;
    let p = CGEvent::location(Some(&event));
    Some((p.x.round() as i32, p.y.round() as i32))
}

// ---- Windows -----------------------------------------------------------------------------------

#[derive(Clone)]
pub struct WinInfo {
    pub hwnd: isize,
    pub title: String,
    pub pid: u32,
    pub process: String,
    pub rect: (i32, i32, i32, i32),
}

fn dict_number(dict: &CFDictionary<CFString, CFType>, key: &CFString) -> Option<i64> {
    dict.get(key).and_then(|v| v.downcast::<CFNumber>().ok()).and_then(|n| n.as_i64())
}

fn dict_string(dict: &CFDictionary<CFString, CFType>, key: &CFString) -> String {
    dict.get(key).and_then(|v| v.downcast::<CFString>().ok()).map(|s| s.to_string()).unwrap_or_default()
}

fn dict_rect(dict: &CFDictionary<CFString, CFType>, key: &CFString) -> Option<CGRect> {
    let bounds = dict.get(key)?.downcast::<CFDictionary>().ok()?;
    let mut rect = CGRect::ZERO;
    // SAFETY: CGRectMakeWithDictionaryRepresentation only reads the bounds dictionary and writes `rect`.
    let ok = unsafe { CGRectMakeWithDictionaryRepresentation(Some(&bounds), &mut rect) };
    ok.then_some(rect)
}

/// Layer-0 windows (normal app windows) in front-to-back order. `on_screen_only` leaves out
/// minimized, hidden and other-Space windows, which is what the listing should show; the focus
/// lookup passes false so a minimized window can still be found and restored.
fn layer0_windows(on_screen_only: bool) -> Vec<WinInfo> {
    let options = if on_screen_only {
        CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements
    } else {
        CGWindowListOption::OptionAll | CGWindowListOption::ExcludeDesktopElements
    };
    let Some(list) = CGWindowListCopyWindowInfo(options, kCGNullWindowID) else {
        return Vec::new();
    };
    // SAFETY: CGWindowListCopyWindowInfo returns a CFArray of CFDictionary window descriptions.
    let list: CFRetained<CFArray<CFDictionary>> = unsafe { CFRetained::cast_unchecked(list) };
    // SAFETY: the kCGWindow* keys are CoreGraphics' constant CFStringRefs, valid for the life of
    // the process, and reading an extern static only needs the unsafe block for that reason.
    let (key_layer, key_bounds, key_owner_pid, key_owner_name, key_name, key_number) = unsafe {
        (kCGWindowLayer, kCGWindowBounds, kCGWindowOwnerPID, kCGWindowOwnerName, kCGWindowName, kCGWindowNumber)
    };
    let mut out = Vec::new();
    for description in list.iter() {
        // SAFETY: each window description maps CFString keys to CoreFoundation values.
        let description: CFRetained<CFDictionary<CFString, CFType>> = unsafe { CFRetained::cast_unchecked(description) };
        // Layer 0 is the normal window layer; menu bar, Dock, floating panels and overlays aren't.
        if dict_number(&description, key_layer).unwrap_or(0) != 0 {
            continue;
        }
        let Some(bounds) = dict_rect(&description, key_bounds) else {
            continue;
        };
        if bounds.size.width < 80.0 || bounds.size.height < 60.0 {
            continue;
        }
        let owner = dict_string(&description, key_owner_name).trim().to_string();
        // kCGWindowName is empty unless Clanker has Screen Recording; fall back to the app name.
        let name = dict_string(&description, key_name).trim().to_string();
        let title = if name.is_empty() { owner.clone() } else { name };
        if title.is_empty() {
            continue;
        }
        let pid = dict_number(&description, key_owner_pid).unwrap_or(0).max(0) as u32;
        let hwnd = dict_number(&description, key_number).unwrap_or(0) as isize;
        let (x, y) = (bounds.origin.x.round() as i32, bounds.origin.y.round() as i32);
        let (w, h) = (bounds.size.width.round() as i32, bounds.size.height.round() as i32);
        out.push(WinInfo { hwnd, title, pid, process: owner, rect: (x, y, x + w, y + h) });
    }
    out
}

/// On-screen layer-0 windows (normal app windows), in front-to-back order.
pub fn list_windows() -> Vec<WinInfo> {
    layer0_windows(true)
}

/// The window with this CGWindowID when it is on screen. A minimized or closed window is `None`,
/// matching the Windows module's `window_info`.
pub fn window_info(hwnd: isize) -> Option<WinInfo> {
    list_windows().into_iter().find(|w| w.hwnd == hwnd)
}

/// The frontmost application and its front-most listed window, or the app alone when it has no
/// normal on-screen window (menu-bar apps, or between window transitions).
pub fn foreground() -> Result<WinInfo, String> {
    // AppKit hands back autoreleased objects (the app, its name, its URL). The pool drains them at
    // the end of the call, so a long session's repeated observe doesn't pile them up on this thread;
    // only owned Rust values (numbers, String) leave the closure.
    let front = autoreleasepool(|_| {
        let workspace = NSWorkspace::sharedWorkspace();
        let app = workspace.frontmostApplication()?;
        let pid = app.processIdentifier().max(0) as u32;
        // The app's display name, falling back to its executable's file name like the Windows process name.
        let process = app
            .localizedName()
            .map(|s| s.to_string())
            .or_else(|| app.executableURL().and_then(|u| u.lastPathComponent()).map(|s| s.to_string()))
            .unwrap_or_default();
        Some((pid, process))
    });
    let (pid, process) = front.ok_or_else(|| "No foreground window.".to_string())?;
    if let Some(win) = list_windows().into_iter().find(|w| w.pid == pid) {
        return Ok(win);
    }
    Ok(WinInfo { hwnd: 0, title: String::new(), pid, process, rect: (0, 0, 0, 0) })
}

pub fn focus_window(window_id: Option<u64>, title: Option<&str>, pid: Option<u32>) -> Result<String, String> {
    // Every layer-0 window, not only the on-screen ones: a minimized window still has to be found
    // so it can be restored and brought forward.
    let windows = layer0_windows(false);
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
        // The hint lists what the model actually saw (the on-screen listing), not every layer-0
        // window: a minimized or other-Space window isn't in the listing it was given.
        let names: Vec<String> = list_windows().iter().take(15).map(|w| format!("{:?} (pid {})", w.title, w.pid)).collect();
        return Err(format!("No matching window. Open windows: {}", names.join(", ")));
    };
    let activated = present_window(&win);
    let process: &str = if win.process.is_empty() { "unknown" } else { &win.process };
    if frontmost_pid() == Some(win.pid) {
        return Ok(format!("Focused window {:?} ({process})", win.title));
    }
    let reason = if activated {
        "macOS accepted the activation but another app is still frontmost"
    } else {
        "macOS refused the activation request"
    };
    Ok(format!(
        "Window {:?} ({process}) wasn't brought to the front: {reason}. It may be minimized, on another Space, or Clanker may need Accessibility permission.",
        win.title
    ))
}

/// Activates the app and raises the window, then waits for the app to become frontmost: activation
/// is a request, not a command (macOS can refuse it: a modal panel in another app, a window on
/// another Space, no Accessibility permission) and an accepted request can take a moment. Polls for
/// up to ~800 ms and returns whether the activation request was accepted.
fn present_window(win: &WinInfo) -> bool {
    let activated = activate_app(win.pid);
    // Restores the window if it is minimized, then raises it inside its app. Best effort: skipped
    // without Accessibility permission.
    raise_window(win);
    let started = Instant::now();
    while frontmost_pid() != Some(win.pid) && started.elapsed() < Duration::from_millis(800) {
        std::thread::sleep(Duration::from_millis(80));
    }
    activated
}

/// Brings a window with this CGWindowID to the front by app and window id, restoring it if it is
/// minimized. Used by the shared code to take focus back from Clanker's own window.
pub fn focus_hwnd(hwnd: isize) -> Result<(), String> {
    let Some(win) = layer0_windows(false).into_iter().find(|w| w.hwnd == hwnd) else {
        return Err("No matching window.".into());
    };
    let activated = present_window(&win);
    if frontmost_pid() == Some(win.pid) {
        return Ok(());
    }
    Err(if activated {
        format!("Window {:?} wasn't brought to the front: macOS accepted the activation but another app is still frontmost.", win.title)
    } else {
        format!("Window {:?} wasn't brought to the front: macOS refused the activation request.", win.title)
    })
}

/// Asks macOS to bring the app forward; true when it accepted the request. AppKit objects stay
/// inside an autorelease pool.
fn activate_app(pid: u32) -> bool {
    autoreleasepool(|_| {
        let Some(app) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid as libc::pid_t) else {
            return false;
        };
        // IgnoringOtherApps is deprecated on macOS 14+ (where activation is always allowed) but is what
        // macOS 13 needs to bring another app forward.
        #[allow(deprecated)]
        let options = NSApplicationActivationOptions::ActivateAllWindows | NSApplicationActivationOptions::ActivateIgnoringOtherApps;
        app.activateWithOptions(options)
    })
}

/// The pid of the application macOS currently treats as frontmost, read inside an autorelease pool.
fn frontmost_pid() -> Option<u32> {
    autoreleasepool(|_| {
        let workspace = NSWorkspace::sharedWorkspace();
        workspace.frontmostApplication().map(|app| app.processIdentifier().max(0) as u32)
    })
}

/// Best-effort AX restore and raise of the window inside its app after activation, matching by
/// title or by screen rect. A minimized window is restored first. Without Accessibility permission
/// this is skipped; activation alone still fronts the app.
fn raise_window(win: &WinInfo) {
    if !accessibility_trusted() {
        return;
    }
    let names = AxNames::new();
    // SAFETY: AXUIElementCreateApplication returns a +1 element for this pid.
    let app = unsafe { AXUIElement::new_application(win.pid as libc::pid_t) };
    // SAFETY: the timeout is a positive number of seconds.
    let _ = unsafe { app.set_messaging_timeout(AX_TIMEOUT_SECS) };
    let Some(windows) = ax_copy(&app, &names.windows).and_then(|v| v.downcast::<CFArray>().ok()) else {
        return;
    };
    // SAFETY: AXWindows is a CFArray of AXUIElement.
    let windows: CFRetained<CFArray<AXUIElement>> = unsafe { CFRetained::cast_unchecked(windows) };
    for i in 0..windows.len() {
        let Some(window) = windows.get(i) else {
            continue;
        };
        let title_matches = !win.title.is_empty() && ax_string(&window, &names.title).is_some_and(|t| t.trim() == win.title);
        let rect_matches = match (ax_point(&window, &names.position), ax_size(&window, &names.size)) {
            (Some(pos), Some(size)) => {
                let (l, t) = (pos.x.round() as i32, pos.y.round() as i32);
                let (r, b) = (l + size.width.round() as i32, t + size.height.round() as i32);
                (l - win.rect.0).abs() <= 4 && (t - win.rect.1).abs() <= 4 && (r - win.rect.2).abs() <= 4 && (b - win.rect.3).abs() <= 4
            }
            _ => false,
        };
        if title_matches || rect_matches {
            // A minimized window has to be un-minimized before it can raise or come to the front.
            if ax_bool(&window, &names.minimized).unwrap_or(false) {
                let no: &CFType = CFBoolean::new(false);
                // SAFETY: `no` is a valid CFType (CFBoolean) and AXMinimized takes a CFBoolean value.
                let _ = unsafe { window.set_attribute_value(&names.minimized, no) };
            }
            // SAFETY: AXRaise is a standard AX action; an error only means this window won't raise.
            let _ = unsafe { window.perform_action(&names.raise) };
            // Setting AXMain is best-effort; "attribute unsupported" is not a failure here.
            let main: &CFType = CFBoolean::new(true);
            // SAFETY: `main` is a valid CFType (CFBoolean) and AXMain takes a CFType value.
            let _ = unsafe { window.set_attribute_value(&names.main, main) };
            return;
        }
    }
}

// ---- Opening apps ------------------------------------------------------------------------------

pub fn open_app(app: &str, check: impl Fn() -> Result<(), String>) -> Result<String, String> {
    let app = app.trim();
    if app.is_empty() {
        return Err("Name an app to open.".into());
    }
    // The shared code's gate (armed, not stopped): a stopped session must not launch anything.
    check()?;
    // `open -a <name>` launches an application by name; `open -- <path>` opens a bundle or file path.
    // Arguments go in an argv array, never through a shell. `--` ends `open`'s own options so a name
    // or path starting with '-' isn't parsed as one.
    let opened = std::process::Command::new("/usr/bin/open").args(["-a", app]).status().map(|s| s.success()).unwrap_or(false)
        || std::process::Command::new("/usr/bin/open").args(["--", app]).status().map(|s| s.success()).unwrap_or(false);
    if !opened {
        return Err(format!("macOS couldn't open \"{app}\". Check the app's name or path."));
    }
    std::thread::sleep(Duration::from_millis(450));
    Ok(format!("Opened {app}"))
}

// ---- Input (CoreGraphics mouse, enigo keyboard) ------------------------------------------------

fn enigo() -> Result<Enigo, String> {
    // Default settings: Enigo marks its events with its own user-data value, releases held keys on
    // drop, and asks macOS for the Accessibility permission once if it is missing.
    Enigo::new(&Settings::default()).map_err(|e| format!("Couldn't start input control: {e}"))
}

fn io_err(e: impl std::fmt::Display) -> String {
    format!("Input failed: {e}")
}

/// User-data marker on every event we post: the value enigo stamps on its own events (its
/// `EVENT_MARKER`). The stop tap skips events carrying it, so Clanker's own input can never
/// trigger a stop.
const EVENT_MARKER: i64 = 100;

/// The mouse button a click is for: picks the CGEvent types, the CGMouseButton and the button
/// number the event carries.
#[derive(Clone, Copy)]
enum MouseButton {
    Left,
    Right,
    Middle,
}

impl MouseButton {
    fn from_name(name: &str) -> Self {
        match name {
            "right" => MouseButton::Right,
            "middle" => MouseButton::Middle,
            _ => MouseButton::Left,
        }
    }

    /// The CGMouseButton for CGEventCreateMouseEvent; Center is the middle button.
    fn cg(self) -> CGMouseButton {
        match self {
            MouseButton::Left => CGMouseButton::Left,
            MouseButton::Right => CGMouseButton::Right,
            MouseButton::Middle => CGMouseButton::Center,
        }
    }

    /// kCGMouseEventButtonNumber: 0 left, 1 right, 2 middle.
    fn number(self) -> i64 {
        i64::from(self.cg().0)
    }

    fn down_type(self) -> CGEventType {
        match self {
            MouseButton::Left => CGEventType::LeftMouseDown,
            MouseButton::Right => CGEventType::RightMouseDown,
            MouseButton::Middle => CGEventType::OtherMouseDown,
        }
    }

    fn up_type(self) -> CGEventType {
        match self {
            MouseButton::Left => CGEventType::LeftMouseUp,
            MouseButton::Right => CGEventType::RightMouseUp,
            MouseButton::Middle => CGEventType::OtherMouseUp,
        }
    }
}

/// One event source for all the events of an action, in the combined session state that enigo
/// posts from too. Also where a click or drag gives up when Clanker may not post input: macOS drops
/// synthetic events silently without the Accessibility permission (which is what `Enigo::new` used
/// to check, and made click and drag fail on), and a click that reports success while nothing
/// happened is worse than an error.
fn event_source() -> Result<CFRetained<CGEventSource>, String> {
    if !accessibility_trusted() {
        return Err("Accessibility permission is needed. Open System Settings → Privacy & Security → Accessibility and turn on Clanker, then try again.".into());
    }
    CGEventSource::new(CGEventSourceStateID::CombinedSessionState).ok_or_else(|| io_err("CoreGraphics couldn't create an event source"))
}

/// Post one mouse event at (x, y), in the top-left global point space, to the HID tap.
///
/// This replaces enigo's `Mouse::button`, which recomputes the location from `NSEvent::mouseLocation`
/// (points, bottom-left origin) against the display's pixel height, so on a 2x Retina screen every
/// click landed a screen height away from where it was aimed. The point given here is already in the
/// space CGWindow bounds, AX positions and `cursor_pos` use. `click_state` is the click index: 1 for
/// a single click, 2 for the second click of a double click (what makes macOS and the app read it as
/// one), 3 for a triple.
fn post_mouse(source: &CGEventSource, kind: CGEventType, x: i32, y: i32, button: MouseButton, click_state: i64) -> Result<(), String> {
    let point = CGPoint { x: f64::from(x), y: f64::from(y) };
    let event =
        CGEvent::new_mouse_event(Some(source), kind, point, button.cg()).ok_or_else(|| io_err("CoreGraphics couldn't create a mouse event"))?;
    CGEvent::set_integer_value_field(Some(&event), CGEventField::MouseEventClickState, click_state);
    // 0 is already the default for the left button; right (1) and middle (2) need it stated.
    CGEvent::set_integer_value_field(Some(&event), CGEventField::MouseEventButtonNumber, button.number());
    // The marker enigo puts on its events, so the stop tap can tell our input from the user's.
    CGEvent::set_integer_value_field(Some(&event), CGEventField::EventSourceUserData, EVENT_MARKER);
    // Only the non-coalesced flag: a mouse event created while the user holds a modifier otherwise
    // carries that modifier's flag, and the click would be delivered as a Cmd/Option/Shift-click.
    CGEvent::set_flags(Some(&event), CGEventFlags::MaskNonCoalesced);
    CGEvent::post(CGEventTapLocation::HIDEventTap, Some(&event));
    Ok(())
}

/// Move the cursor to (x, y) by posting a mouse-moved event there. enigo's `move_mouse` would move
/// it too, but this keeps every pointer event of a click on one source and one coordinate space.
fn move_cursor_to(source: &CGEventSource, x: i32, y: i32) -> Result<(), String> {
    post_mouse(source, CGEventType::MouseMoved, x, y, MouseButton::Left, 0)
}

/// A posted mouse-down that still owes its mouse-up. A failed event post after the press must never
/// leave the button logically down for the whole system, so a guard that is dropped while armed
/// posts the matching up event at the last point reached, best effort.
struct HeldButton<'a> {
    source: &'a CGEventSource,
    button: MouseButton,
    click_state: i64,
    x: i32,
    y: i32,
    down: bool,
}

impl<'a> HeldButton<'a> {
    /// A guard for a mouse-down about to be posted at (x, y); it only owes an up after `pressed`.
    fn new(source: &'a CGEventSource, button: MouseButton, click_state: i64, x: i32, y: i32) -> Self {
        HeldButton { source, button, click_state, x, y, down: false }
    }

    /// The mouse-down was posted: from here the guard owes a mouse-up.
    fn pressed(&mut self) {
        self.down = true;
    }

    /// The drag reached (x, y): where the guard's mouse-up goes if a later post fails.
    fn moved_to(&mut self, x: i32, y: i32) {
        self.x = x;
        self.y = y;
    }

    /// Posts the matching mouse-up at the last point reached and disarms the guard.
    fn release(&mut self) -> Result<(), String> {
        self.down = false;
        post_mouse(self.source, self.button.up_type(), self.x, self.y, self.button, self.click_state)
    }
}

impl Drop for HeldButton<'_> {
    fn drop(&mut self) {
        if self.down {
            // Best effort: the caller is already returning an error from a failed post.
            let _ = post_mouse(self.source, self.button.up_type(), self.x, self.y, self.button, self.click_state);
        }
    }
}

pub fn click(x: i32, y: i32, button: &str, count: u8) -> Result<String, String> {
    let source = event_source()?;
    let b = MouseButton::from_name(button);
    move_cursor_to(&source, x, y)?;
    std::thread::sleep(Duration::from_millis(25));
    let n = count.max(1);
    for i in 0..n {
        if i > 0 {
            std::thread::sleep(Duration::from_millis(70));
        }
        // 1 for a single click, 2 for the second press of a double click, 3 for a triple.
        let click_state = i64::from(i) + 1;
        // The guard releases the button if a post after the press fails.
        let mut held = HeldButton::new(&source, b, click_state, x, y);
        post_mouse(&source, b.down_type(), x, y, b, click_state)?;
        held.pressed();
        std::thread::sleep(Duration::from_millis(12));
        held.release()?;
    }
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
        // enigo's Meta is Command on macOS, so cmd/command/super/win all use it as on Windows.
        "win" | "meta" | "cmd" | "command" | "super" => Key::Meta,
        "enter" | "return" => Key::Return,
        "tab" => Key::Tab,
        "esc" | "escape" => Key::Escape,
        "space" => Key::Space,
        "backspace" => Key::Backspace,
        "delete" | "del" => Key::Delete,
        // enigo has no Insert/PrintScr Key on macOS (those variants are Windows/Linux only), so
        // pass the Mac virtual key codes a PC keyboard sends for them: Insert = Help (kVK_Help
        // 0x72), Print Screen = F13 (kVK_F13 0x69); enigo forwards Key::Other as a raw CGKeyCode.
        "insert" | "ins" => Key::Other(0x72),
        "home" => Key::Home,
        "end" => Key::End,
        "up" | "arrowup" => Key::UpArrow,
        "down" | "arrowdown" => Key::DownArrow,
        "left" | "arrowleft" => Key::LeftArrow,
        "right" | "arrowright" => Key::RightArrow,
        "pageup" | "pgup" => Key::PageUp,
        "pagedown" | "pgdn" => Key::PageDown,
        "printscreen" | "prtsc" => Key::Other(0x69),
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
        e.key(*k, Direction::Press).map_err(io_err)?;
    }
    e.key(*main, Direction::Click).map_err(io_err)?;
    for k in mods.iter().rev() {
        e.key(*k, Direction::Release).map_err(io_err)?;
    }
    Ok(())
}

pub fn scroll(x: Option<i32>, y: Option<i32>, dy: i32, dx: i32) -> Result<String, String> {
    // The cursor is placed with our own CGEvent, the same path click uses; enigo's move_mouse
    // computes the point from its location() delta, which is wrong on Retina displays.
    if let (Some(x), Some(y)) = (x, y) {
        let source = event_source()?;
        move_cursor_to(&source, x, y)?;
        std::thread::sleep(Duration::from_millis(20));
    }
    let mut e = enigo()?;
    if dy != 0 {
        e.scroll(dy, Axis::Vertical).map_err(io_err)?;
    }
    if dx != 0 {
        e.scroll(dx, Axis::Horizontal).map_err(io_err)?;
    }
    Ok(format!("Scrolled {} (dy {dy}, dx {dx})", if dy > 0 { "up" } else if dy < 0 { "down" } else { "sideways" }))
}

pub fn drag(x1: i32, y1: i32, x2: i32, y2: i32, ms: u64) -> Result<(), String> {
    let source = event_source()?;
    move_cursor_to(&source, x1, y1)?;
    std::thread::sleep(Duration::from_millis(30));
    // Press at the start point, post the drag along the path, release at the end point. The guard
    // posts the release at the last point reached if any event after the press fails, so the button
    // is never left down.
    let mut held = HeldButton::new(&source, MouseButton::Left, 1, x1, y1);
    post_mouse(&source, CGEventType::LeftMouseDown, x1, y1, MouseButton::Left, 1)?;
    held.pressed();
    let steps = (ms / 16).clamp(4, 120);
    for i in 1..=steps {
        let t = i as f64 / steps as f64;
        let x = x1 + ((x2 - x1) as f64 * t).round() as i32;
        let y = y1 + ((y2 - y1) as f64 * t).round() as i32;
        post_mouse(&source, CGEventType::LeftMouseDragged, x, y, MouseButton::Left, 1)?;
        held.moved_to(x, y);
        std::thread::sleep(Duration::from_millis((ms / steps).max(1)));
    }
    held.release()?;
    Ok(())
}

/// Screen capture on macOS goes through xcap in `capture_screen`; this Windows-shaped entry point
/// exists only to keep the platform interface whole, and is never called on macOS.
#[allow(dead_code)]
pub fn capture(_x: i32, _y: i32, _w: u32, _h: u32) -> Result<image::RgbaImage, String> {
    Err("Screen capture on macOS goes through xcap in capture_screen.".into())
}

// ---- Accessibility (AX) ------------------------------------------------------------------------

/// Messaging timeout for every element we make. A hung app answers nothing after this, so it can
/// never block the host for long.
const AX_TIMEOUT_SECS: f32 = 0.25;

/// One AX walk at a time: the overlay can ask for observe and frame at once, and this keeps only
/// one thread ever waiting on a slow app.
static AX_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The AX attribute and action names. objc2-application-services 0.3 does not bind the
/// kAX*Attribute / kAX*Action constants (they are plain CFStringRefs in AXAttributeConstants.h),
/// so we build the same strings ourselves once per call.
struct AxNames {
    role: CFRetained<CFString>,
    subrole: CFRetained<CFString>,
    title: CFRetained<CFString>,
    description: CFRetained<CFString>,
    placeholder: CFRetained<CFString>,
    value: CFRetained<CFString>,
    position: CFRetained<CFString>,
    size: CFRetained<CFString>,
    children: CFRetained<CFString>,
    focused_window: CFRetained<CFString>,
    focused_element: CFRetained<CFString>,
    windows: CFRetained<CFString>,
    main: CFRetained<CFString>,
    raise: CFRetained<CFString>,
    minimized: CFRetained<CFString>,
}

impl AxNames {
    fn new() -> Self {
        AxNames {
            role: CFString::from_static_str("AXRole"),
            subrole: CFString::from_static_str("AXSubrole"),
            title: CFString::from_static_str("AXTitle"),
            description: CFString::from_static_str("AXDescription"),
            placeholder: CFString::from_static_str("AXPlaceholderValue"),
            value: CFString::from_static_str("AXValue"),
            position: CFString::from_static_str("AXPosition"),
            size: CFString::from_static_str("AXSize"),
            children: CFString::from_static_str("AXChildren"),
            focused_window: CFString::from_static_str("AXFocusedWindow"),
            focused_element: CFString::from_static_str("AXFocusedUIElement"),
            windows: CFString::from_static_str("AXWindows"),
            main: CFString::from_static_str("AXMain"),
            raise: CFString::from_static_str("AXRaise"),
            minimized: CFString::from_static_str("AXMinimized"),
        }
    }
}

/// Copy one attribute (+1 retained) from an AX element. Any error (unsupported attribute, no value,
/// app busy) just means the attribute is absent; no AX error ever aborts a walk.
fn ax_copy(el: &AXUIElement, attribute: &CFString) -> Option<CFRetained<CFType>> {
    let mut out: *const CFType = std::ptr::null();
    // SAFETY: `out` is a valid out-pointer for AXUIElementCopyAttributeValue, which follows the
    // Create rule (returns +1 retained on success, leaves it null on error).
    let err = unsafe { el.copy_attribute_value(attribute, NonNull::from(&mut out)) };
    if err != AXError::Success {
        return None;
    }
    let ptr = NonNull::new(out.cast_mut())?;
    // SAFETY: success means `out` holds a +1 CFType that we now own.
    Some(unsafe { CFRetained::from_raw(ptr) })
}

fn ax_string(el: &AXUIElement, attribute: &CFString) -> Option<String> {
    let value = ax_copy(el, attribute)?;
    let string = value.downcast::<CFString>().ok()?;
    Some(string.to_string())
}

/// A boolean AX attribute (AXMinimized), or None when it is absent or not a CFBoolean.
fn ax_bool(el: &AXUIElement, attribute: &CFString) -> Option<bool> {
    let value = ax_copy(el, attribute)?;
    value.downcast::<CFBoolean>().ok().map(|flag| flag.as_bool())
}

fn ax_point(el: &AXUIElement, attribute: &CFString) -> Option<CGPoint> {
    let value = ax_copy(el, attribute)?.downcast::<AXValue>().ok()?;
    let mut point = CGPoint { x: 0.0, y: 0.0 };
    // SAFETY: kAXValueCGPointType makes AXValueGetValue write one CGPoint into `point`.
    let ok = unsafe { value.value(AXValueType::CGPoint, NonNull::from(&mut point).cast()) };
    ok.then_some(point)
}

fn ax_size(el: &AXUIElement, attribute: &CFString) -> Option<CGSize> {
    let value = ax_copy(el, attribute)?.downcast::<AXValue>().ok()?;
    let mut size = CGSize { width: 0.0, height: 0.0 };
    // SAFETY: kAXValueCGSizeType makes AXValueGetValue write one CGSize into `size`.
    let ok = unsafe { value.value(AXValueType::CGSize, NonNull::from(&mut size).cast()) };
    ok.then_some(size)
}

/// The label the listing shows: title, then description, then placeholder text, then the string
/// value. Trimmed; empty when the element has none.
///
/// AXValue is read only for single-line text fields (`AXTextField`, `AXSearchField`, `AXComboBox`)
/// and never for a password field. In a text area, document, web area or any other role AXValue is
/// the whole content (a document's entire text), which would pull huge strings over AX's IPC for
/// every element of every walk.
fn ax_label(el: &AXUIElement, names: &AxNames, ax_role: &str, is_password: bool) -> String {
    for attribute in [&names.title, &names.description, &names.placeholder] {
        if let Some(text) = ax_string(el, attribute) {
            let text = text.trim();
            if !text.is_empty() {
                return text.to_string();
            }
        }
    }
    let single_line = matches!(ax_role, "AXTextField" | "AXSearchField" | "AXComboBox");
    if !is_password && single_line {
        if let Some(text) = ax_string(el, &names.value) {
            let text = text.trim();
            if !text.is_empty() {
                return text.to_string();
            }
        }
    }
    String::new()
}

/// AX roles mapped onto the Windows ControlType names the listing and the model's prompt use.
fn map_role(ax_role: &str) -> &'static str {
    match ax_role {
        "AXButton" | "AXDisclosureTriangle" | "AXColorWell" => "Button",
        "AXCheckBox" => "CheckBox",
        "AXRadioButton" => "RadioButton",
        "AXPopUpButton" | "AXMenuButton" | "AXComboBox" => "ComboBox",
        "AXTextField" | "AXTextArea" | "AXSearchField" | "AXSecureTextField" => "Edit",
        "AXStaticText" | "AXHeading" => "Text",
        "AXLink" => "Hyperlink",
        "AXMenuItem" | "AXMenuBarItem" | "AXMenuExtra" => "MenuItem",
        "AXCell" => "DataItem",
        "AXRow" => "ListItem",
        "AXOutline" => "Tree",
        "AXSlider" => "Slider",
        "AXIncrementor" => "Spinner",
        "AXImage" => "Image",
        "AXGroup" | "AXRadioGroup" | "AXTabGroup" | "AXList" | "AXToolbar" => "Group",
        "AXScrollArea" | "AXSplitGroup" | "AXLayoutArea" | "AXSplitter" | "AXPane" => "Pane",
        "AXWindow" | "AXSheet" | "AXPopover" => "Window",
        "AXWebArea" => "Document",
        _ => "Element",
    }
}

/// Roles listed even when they have no name, as in the Windows walk.
fn is_interactive(role: &str) -> bool {
    matches!(
        role,
        "Button"
            | "CheckBox"
            | "RadioButton"
            | "ComboBox"
            | "Edit"
            | "Hyperlink"
            | "ListItem"
            | "MenuItem"
            | "TabItem"
            | "SplitButton"
            | "Slider"
            | "Spinner"
            | "TreeItem"
            | "DataItem"
            | "Document"
    )
}

/// Union of the active displays in the top-left global display space (points), or None when
/// CoreGraphics can't list them (then no element is skipped as off-screen).
fn screen_union() -> Option<CGRect> {
    let mut ids = [0u32; 16];
    let mut count: u32 = 0;
    // SAFETY: `ids` has 16 entries and we tell CoreGraphics its length; it writes at most that many
    // display IDs and the count into `count`.
    let err = unsafe { CGGetActiveDisplayList(ids.len() as u32, ids.as_mut_ptr(), &mut count) };
    if err != CGError::Success || count == 0 {
        return None;
    }
    let count = (count as usize).min(ids.len());
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for id in &ids[..count] {
        let bounds = CGDisplayBounds(*id);
        min_x = min_x.min(bounds.origin.x);
        min_y = min_y.min(bounds.origin.y);
        max_x = max_x.max(bounds.origin.x + bounds.size.width);
        max_y = max_y.max(bounds.origin.y + bounds.size.height);
    }
    Some(CGRect::new(CGPoint { x: min_x, y: min_y }, CGSize { width: max_x - min_x, height: max_y - min_y }))
}

fn on_screens(cx: f64, cy: f64, screens: Option<CGRect>) -> bool {
    match screens {
        Some(s) => cx >= s.origin.x && cx < s.origin.x + s.size.width && cy >= s.origin.y && cy < s.origin.y + s.size.height,
        None => true,
    }
}

pub struct WalkOut {
    pub elements: Vec<Element>,
    pub focused: Option<FocusedInfo>,
    pub note: Option<String>,
    pub truncated: bool,
}

/// Only the Windows side can tell the focus without reading the window; here the caller takes a full
/// look instead.
pub fn focused() -> Result<Option<FocusedInfo>, String> {
    Err("Not read on its own on macOS.".into())
}

/// Iterative AX walk of the app's focused window with the same budgets as the Windows walk: at
/// most MAX_ELEMENTS listed, DURATION_BUDGET_MS spent, depth 18, 1600 nodes visited, 250 children
/// per node, stack of 4000. Hitting any of them sets `truncated`.
pub fn uia_observe(_hwnd: isize, pid: u32) -> Result<WalkOut, String> {
    use super::{DURATION_BUDGET_MS, MAX_ELEMENTS, MAX_NAME};
    if !accessibility_trusted() {
        return Err("Accessibility permission is needed. Open System Settings → Privacy & Security → Accessibility and turn on Clanker, then try again.".into());
    }
    let started = Instant::now();
    let _guard = AX_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let names = AxNames::new();
    // SAFETY: AXUIElementCreateApplication returns a +1 element for a process id; it never fails
    // for a live pid and every message to a dead one just returns an error.
    let app = unsafe { AXUIElement::new_application(pid as libc::pid_t) };
    // SAFETY: the timeout is a positive number of seconds.
    let _ = unsafe { app.set_messaging_timeout(AX_TIMEOUT_SECS) };

    let focused = ax_copy(&app, &names.focused_element).and_then(|v| v.downcast::<AXUIElement>().ok()).map(|el| {
        // The raw AX role picks the ControlType name and also decides whether AXValue may be read.
        let ax_role = ax_string(&el, &names.role).unwrap_or_default();
        let role = map_role(&ax_role);
        let is_password = ax_string(&el, &names.subrole).as_deref() == Some("AXSecureTextField");
        let name = ax_label(&el, &names, &ax_role, is_password);
        FocusedInfo { role: role.to_string(), name: name.chars().take(60).collect(), is_password }
    });

    // Root is the app's focused window, falling back to the app element (whose children are its
    // windows) when the app has no focused window.
    let root = match ax_copy(&app, &names.focused_window) {
        Some(v) => v.downcast::<AXUIElement>().unwrap_or_else(|_| app.clone()),
        None => app.clone(),
    };
    let screens = screen_union();
    let mut elements: Vec<Element> = Vec::new();
    let mut truncated = false;
    let mut stack: Vec<(CFRetained<AXUIElement>, usize)> = vec![(root, 0)];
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
            if let Some(role_name) = ax_string(&el, &names.role) {
                let role = map_role(&role_name);
                let center = match (ax_point(&el, &names.position), ax_size(&el, &names.size)) {
                    (Some(pos), Some(size)) if size.width > 0.0 && size.height > 0.0 => {
                        let (cx, cy) = (pos.x + size.width / 2.0, pos.y + size.height / 2.0);
                        on_screens(cx, cy, screens).then_some((cx, cy))
                    }
                    _ => None,
                };
                if let Some((cx, cy)) = center {
                    // Only Edit can be a secure field (AXSecureTextField, or AXTextField with that
                    // subrole), so the extra round trip is only paid there.
                    let is_password = role == "Edit" && ax_string(&el, &names.subrole).as_deref() == Some("AXSecureTextField");
                    let name = ax_label(&el, &names, &role_name, is_password);
                    if !name.is_empty() || is_interactive(role) {
                        elements.push(Element {
                            cx: cx.round() as i32,
                            cy: cy.round() as i32,
                            role: role.to_string(),
                            name: name.chars().take(MAX_NAME).collect(),
                            is_password,
                        });
                    }
                }
            }
        }
        if depth < 18 {
            let children = ax_copy(&el, &names.children).and_then(|v| v.downcast::<CFArray>().ok());
            if let Some(children) = children {
                // SAFETY: AXChildren is always a CFArray of AXUIElement.
                let children: CFRetained<CFArray<AXUIElement>> = unsafe { CFRetained::cast_unchecked(children) };
                let len = children.len();
                let take = if len > 250 {
                    truncated = true;
                    250
                } else {
                    len
                };
                // Push in reverse so the stack pops children in their natural order.
                for i in (0..take).rev() {
                    if let Some(child) = children.get(i) {
                        if stack.len() < 4000 {
                            stack.push((child, depth + 1));
                        }
                    }
                }
            }
        }
    }
    if std::env::var_os("CLANKER_COMPUTER_TIMING").is_some() {
        eprintln!("ax walk: visited {visited}, kept {}, truncated {truncated}, {} ms", elements.len(), started.elapsed().as_millis());
    }
    Ok(WalkOut { elements, focused, note: None, truncated })
}

// ---- Esc Esc to stop ---------------------------------------------------------------------------

static ESC_STOP: OnceLock<std::sync::Weak<super::Computer>> = OnceLock::new();
/// The last Esc press on `monotonic_ms`, stored as tick + 1 so 0 means "no press on record": the
/// first press after start can never be read as the second of a pair.
static LAST_ESC: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// macOS virtual key code for Escape (kVK_Escape).
const ESC_KEYCODE: i64 = 53;
/// How close together two Esc presses must be to count as the stop gesture.
const ESC_DOUBLE_MS: u64 = 650;

/// Notes an Esc press and says whether it is the second of a pair within `ESC_DOUBLE_MS`. Both
/// presses are timed on the monotonic clock, so a change of the system clock can neither fake a
/// second press nor hide a real one.
fn esc_double_press() -> bool {
    let now = monotonic_ms();
    let last = LAST_ESC.swap(now + 1, std::sync::atomic::Ordering::SeqCst);
    if last != 0 && now.saturating_sub(last - 1) < ESC_DOUBLE_MS {
        // Re-arm: a third press starts a fresh pair.
        LAST_ESC.store(0, std::sync::atomic::Ordering::SeqCst);
        return true;
    }
    false
}

// SAFETY: the callback is a valid CGEventTapCallBack: it only reads the event when the type is
// KeyDown and never retains anything beyond the call.
unsafe extern "C-unwind" fn esc_tap_callback(
    _proxy: CGEventTapProxy,
    event_type: CGEventType,
    event: NonNull<CGEvent>,
    user_info: *mut c_void,
) -> *mut CGEvent {
    if matches!(event_type, CGEventType::TapDisabledByTimeout | CGEventType::TapDisabledByUserInput) {
        // macOS disabled our tap. Re-enable it through the port pointer install_stop_hook stored in
        // the slot passed as user_info (still alive: it sits on the run-loop thread's stack, which
        // never unwinds because CFRunLoopRun never returns).
        // SAFETY: `user_info` is that slot pointer; only the run-loop thread touches the slot.
        let port = unsafe { (*user_info.cast::<std::cell::Cell<*const CFMachPort>>()).get() };
        // SAFETY: `port` is either null or points to the CFMachPort owned by that same thread's `tap`.
        if let Some(port) = unsafe { port.as_ref() } {
            CGEvent::tap_enable(port, true);
        }
        return event.as_ptr();
    }
    if event_type == CGEventType::KeyDown {
        // SAFETY: a KeyDown event carries a valid CGEvent; we only read its integer fields.
        let pressed = unsafe { event.as_ref() };
        // Holding Esc down autorepeats key-down events: that is one press, not two.
        if CGEvent::integer_value_field(Some(pressed), CGEventField::KeyboardEventAutorepeat) != 0 {
            return event.as_ptr();
        }
        // Clanker's own injected input (enigo's keys and the mouse events post_mouse posts) carries
        // this marker; a person pressing Esc never does, so the hook can't stop the session on it.
        if CGEvent::integer_value_field(Some(pressed), CGEventField::EventSourceUserData) == EVENT_MARKER {
            return event.as_ptr();
        }
        let keycode = CGEvent::integer_value_field(Some(pressed), CGEventField::KeyboardEventKeycode);
        if keycode == ESC_KEYCODE && esc_double_press() {
            if let Some(computer) = ESC_STOP.get().and_then(|w| w.upgrade()) {
                // Read `armed` under the lock, drop the guard, then stop (stop takes the lock). A
                // poisoned lock is recovered from rather than unwrapped: this runs inside an FFI
                // callback, where a panic would unwind through CoreFoundation's run loop.
                let armed = computer.inner.lock().unwrap_or_else(|e| e.into_inner()).armed;
                if armed {
                    computer.stop();
                }
            }
        }
    }
    event.as_ptr()
}

/// A listen-only keyboard event tap: two Esc presses within 650 ms stop a running session,
/// wherever the keyboard focus is. Installed once, on its own run-loop thread. Creating the tap
/// needs Accessibility or Input Monitoring permission; if the tap can't be created this returns
/// quietly and the overlay's Stop button still works.
pub fn install_stop_hook(computer: std::sync::Weak<super::Computer>) {
    let _ = ESC_STOP.set(computer);
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let _ = std::thread::Builder::new().name("clanker-stop-hook".into()).spawn(|| {
            // The callback needs the tap's port to re-enable the tap if macOS disables it. The port
            // only exists after CGEventTapCreate returns, so hand the callback a pointer to this
            // stack slot and fill it in right after creation. The slot outlives every callback
            // because the run loop below never returns.
            let slot: std::cell::Cell<*const CFMachPort> = std::cell::Cell::new(std::ptr::null());
            // CGEventMaskBit(kCGEventKeyDown): only key-down events reach the callback.
            let mask: CGEventMask = 1 << (CGEventType::KeyDown.0 as u64);
            // SAFETY: `esc_tap_callback` has the CGEventTapCallBack signature; `user_info` points to
            // `slot`, which stays alive for as long as this thread's run loop dispatches events.
            let tap = unsafe {
                CGEvent::tap_create(
                    CGEventTapLocation::SessionEventTap,
                    CGEventTapPlacement::HeadInsertEventTap,
                    CGEventTapOptions::ListenOnly,
                    mask,
                    Some(esc_tap_callback),
                    std::ptr::from_ref(&slot).cast_mut().cast::<c_void>(),
                )
            };
            let Some(tap) = tap else {
                return;
            };
            slot.set(CFRetained::as_ptr(&tap).as_ptr());
            let Some(source) = CFMachPort::new_run_loop_source(None, Some(&tap), 0) else {
                return;
            };
            let Some(run_loop) = CFRunLoop::current() else {
                return;
            };
            // SAFETY: kCFRunLoopCommonModes is CoreFoundation's constant common-mode object, valid
            // for the life of the process.
            run_loop.add_source(Some(&source), unsafe { kCFRunLoopCommonModes });
            CGEvent::tap_enable(&tap, true);
            // Never returns: the run loop dispatches key events to `esc_tap_callback`.
            CFRunLoop::run();
        });
    });
}
