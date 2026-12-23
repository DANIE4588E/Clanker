//! Interactive terminals for the desktop app's workbench: cmd, PowerShell and bash (Git Bash or
//! WSL on Windows) in a pseudo-console, as a terminal app would run them.
//!
//! A terminal outlives the view showing it. Its output goes to a replay buffer as well as to
//! whoever is watching, so a view that comes back (the pane was split, the sidebar reopened, the page
//! reloaded) picks up the session with its history. Each view has a WebSocket of its own, which
//! carries output one way and keystrokes and size changes the other. As HTTP requests they shared the
//! web view's six connections with everything else, so a few open terminals or running commands left
//! typing waiting for one of those to end.
//!
//! A terminal also says where its shell is working, and follows it there (`cd`, `pushd`): from the
//! operating system for shells that move their process folder, from the prompt for PowerShell, which
//! doesn't. Where one leaves off is where the next terminal for the same chat or project starts.

use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket};
use futures_util::{SinkExt, StreamExt};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, Notify};

use crate::{ApiError, ApiResult};

/// How much output a terminal keeps for views that attach later.
const REPLAY_BYTES: usize = 512 * 1024;
/// Output sent to a view that it hasn't said it has drawn. Past this the view is behind (a flood of
/// output), and gets no more until it catches up, rather than having it pile up in the page.
const WINDOW_BYTES: usize = 1024 * 1024;
/// How much output goes to a view in one message: a console writes in many small pieces.
const MESSAGE_BYTES: usize = 64 * 1024;
/// Terminals open at once, so a runaway page can't fill the machine with shells.
const MAX_TERMINALS: usize = 32;

#[derive(Serialize, Clone)]
pub struct ShellInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub available: bool,
}

/// A program on PATH, as `where` / `which` would find it.
fn which(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    let exts: Vec<String> = if cfg!(windows) && Path::new(name).extension().is_none() {
        std::env::var("PATHEXT").unwrap_or_else(|_| ".EXE;.CMD;.BAT".into()).split(';').map(|e| e.to_lowercase()).collect()
    } else {
        vec![String::new()]
    };
    for dir in std::env::split_paths(&path) {
        for ext in &exts {
            let candidate = dir.join(format!("{name}{ext}"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Git for Windows' bash, which most Windows developers mean by "bash".
#[cfg(windows)]
fn git_bash() -> Option<PathBuf> {
    let mut roots: Vec<PathBuf> = ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"]
        .iter()
        .filter_map(|v| std::env::var_os(v).map(|p| PathBuf::from(p).join("Git")))
        .collect();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        roots.push(PathBuf::from(local).join("Programs").join("Git"));
    }
    // git.exe on PATH is usually <Git>\cmd\git.exe.
    if let Some(git) = which("git") {
        if let Some(root) = git.parent().and_then(|p| p.parent()) {
            roots.push(root.to_path_buf());
        }
    }
    roots.into_iter().map(|r| r.join("bin").join("bash.exe")).find(|p| p.is_file())
}

/// The program and arguments for a shell id, or None when the computer doesn't have it.
fn command_for(shell: &str) -> Option<(PathBuf, Vec<&'static str>, bool)> {
    // (program, args, is Git Bash)
    #[cfg(windows)]
    {
        match shell {
            "cmd" => {
                let comspec = std::env::var_os("ComSpec").map(PathBuf::from).filter(|p| p.is_file());
                comspec.or_else(|| which("cmd")).map(|p| (p, vec![], false))
            }
            "powershell" => which("pwsh")
                .or_else(|| which("powershell"))
                .map(|p| (p, vec!["-NoLogo"], false)),
            "bash" => git_bash()
                .map(|p| (p, vec!["--login", "-i"], true))
                // WSL's bash.exe, in System32.
                .or_else(|| which("bash").map(|p| (p, vec![], false))),
            _ => None,
        }
    }
    #[cfg(not(windows))]
    {
        match shell {
            "bash" => which("bash").map(|p| (p, vec!["-l"], false)),
            "zsh" => which("zsh").map(|p| (p, vec!["-l"], false)),
            "powershell" => which("pwsh").map(|p| (p, vec!["-NoLogo"], false)),
            "sh" => Some((PathBuf::from("/bin/sh"), vec![], false)),
            _ => None,
        }
    }
}

/// The shells this computer offers, in menu order.
pub fn shells() -> Vec<ShellInfo> {
    let ids: &[(&'static str, &'static str)] = if cfg!(windows) {
        &[("powershell", "PowerShell"), ("cmd", "Command Prompt"), ("bash", "Bash")]
    } else if cfg!(target_os = "macos") {
        &[("zsh", "zsh"), ("bash", "Bash"), ("powershell", "PowerShell")]
    } else {
        &[("bash", "Bash"), ("zsh", "zsh"), ("sh", "sh"), ("powershell", "PowerShell")]
    };
    ids.iter().map(|(id, name)| ShellInfo { id, name, available: command_for(id).is_some() }).collect()
}

/// Where a process is working, as the operating system sees it: the folder `cd` moves for cmd, bash
/// and zsh. PowerShell keeps its folder to itself, so its prompt gives it out instead (see
/// `announced`). None when the process is gone or this can't be had for it.
pub fn process_cwd(pid: u32) -> Option<PathBuf> {
    #[cfg(windows)]
    return process_cwd_windows(pid);
    #[cfg(target_os = "macos")]
    return process_cwd_macos(pid);
    #[cfg(target_os = "linux")]
    return std::fs::read_link(format!("/proc/{pid}/cwd")).ok();
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = pid;
        None
    }
}

/// The folder a Windows process is working in, read out of its process environment block: an
/// undocumented layout, but the same one every terminal app that shows the folder relies on, and
/// stable since the 32/64-bit split settled. 32-bit processes on this 64-bit host aren't read; no
/// shell we start is one.
#[cfg(windows)]
fn process_cwd_windows(pid: u32) -> Option<PathBuf> {
    use std::ffi::c_void;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::Diagnostics::Debug::ReadProcessMemory;
    use windows::Win32::System::Threading::{
        OpenProcess, PEB, PROCESS_BASIC_INFORMATION, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ,
    };
    use windows::Wdk::System::Threading::{NtQueryInformationProcess, ProcessBasicInformation};

    if std::mem::size_of::<usize>() != 8 {
        return None;
    }
    // The current directory inside RTL_USER_PROCESS_PARAMETERS (a handle, then a UNICODE_STRING).
    const CWD_LENGTH: usize = 0x38;
    const CWD_BUFFER: usize = 0x40;

    struct Owned(HANDLE);
    impl Drop for Owned {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
    unsafe fn read<T: Copy>(handle: HANDLE, at: usize) -> Option<T> {
        let mut value: T = unsafe { std::mem::zeroed() };
        let mut got = 0usize;
        unsafe {
            ReadProcessMemory(handle, at as *const c_void, &mut value as *mut T as *mut c_void, std::mem::size_of::<T>(), Some(&mut got))
        }
        .ok()?;
        (got == std::mem::size_of::<T>()).then_some(value)
    }

    let handle = Owned(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, false, pid).ok()? });
    let mut basic = PROCESS_BASIC_INFORMATION::default();
    let status = unsafe {
        NtQueryInformationProcess(
            handle.0,
            ProcessBasicInformation,
            &mut basic as *mut _ as *mut c_void,
            std::mem::size_of_val(&basic) as u32,
            std::ptr::null_mut(),
        )
    };
    if !status.is_ok() || basic.PebBaseAddress.is_null() {
        return None;
    }
    let params = unsafe { read::<*mut c_void>(handle.0, basic.PebBaseAddress as usize + std::mem::offset_of!(PEB, ProcessParameters))? };
    if params.is_null() {
        return None;
    }
    let params = params as usize;
    let length = unsafe { read::<u16>(handle.0, params + CWD_LENGTH)? } as usize;
    let buffer = unsafe { read::<usize>(handle.0, params + CWD_BUFFER)? };
    if length == 0 || length > 1024 || buffer == 0 {
        return None;
    }
    let mut wide = vec![0u16; length / 2];
    let mut got = 0usize;
    unsafe {
        ReadProcessMemory(handle.0, buffer as *const c_void, wide.as_mut_ptr() as *mut c_void, wide.len() * 2, Some(&mut got)).ok()?;
    }
    wide.truncate(got / 2);
    let mut text = String::from_utf16_lossy(&wide).trim_end_matches('\0').to_string();
    // The folder as a path, without the trailing slash a drive root is made of.
    if text.ends_with('\\') && text.len() > 3 {
        text.pop();
    }
    (!text.is_empty()).then_some(PathBuf::from(text))
}

/// The folder a macOS process is working in, from the kernel's note of its working directory.
#[cfg(target_os = "macos")]
fn process_cwd_macos(pid: u32) -> Option<PathBuf> {
    let mut info: libc::proc_vnodepathinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of_val(&info) as libc::c_int;
    let read = unsafe { libc::proc_pidinfo(pid as libc::c_int, libc::PROC_PIDVNODEPATHINFO, 0, &mut info as *mut _ as *mut libc::c_void, size) };
    if read != size {
        return None;
    }
    let bytes: Vec<u8> = info.pvi_cdir.vip_path.iter().flatten().map(|c| *c as u8).take_while(|b| *b != 0).collect();
    std::str::from_utf8(&bytes).ok().map(PathBuf::from)
}

/// Where each chat or project's terminals were last working, in a small file beside the host's other
/// notes, so the next terminal for one opens where the last one left off rather than in the folder the
/// chat's files happen to be in.
#[derive(Default)]
pub struct LastFolders {
    /// Where they're kept; empty when there's nowhere to keep them (a test's `default()`).
    path: PathBuf,
    saved: Mutex<HashMap<String, PathBuf>>,
}

impl LastFolders {
    pub fn load(path: PathBuf) -> Self {
        let saved = std::fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str::<HashMap<String, String>>(&text).ok())
            .map(|kept| kept.into_iter().map(|(key, dir)| (key, crate::paths::from_input(&dir))).collect())
            .unwrap_or_default();
        Self { path, saved: Mutex::new(saved) }
    }

    /// The folder to start a terminal for `key` (a chat or project) in: where its last one was
    /// working, as long as that folder is still there.
    pub fn start(&self, key: &str) -> Option<PathBuf> {
        let dir = self.saved.lock().unwrap().get(key).cloned()?;
        dir.is_dir().then_some(dir)
    }

    /// Notes where a terminal for `key` is working, writing the file when that is news.
    pub fn remember(&self, key: &str, dir: &Path) {
        let mut saved = self.saved.lock().unwrap();
        if saved.get(key).is_some_and(|kept| kept == dir) {
            return;
        }
        saved.insert(key.to_string(), dir.to_path_buf());
        if self.path.as_os_str().is_empty() {
            return;
        }
        let kept: HashMap<&str, String> = saved.iter().map(|(k, d)| (k.as_str(), crate::paths::display(d))).collect();
        // Best effort: a note that never gets written costs one folder, nothing more.
        if let (Ok(text), Some(parent)) = (serde_json::to_string_pretty(&kept), self.path.parent()) {
            let _ = std::fs::create_dir_all(parent);
            let _ = std::fs::write(&self.path, text);
        }
    }
}

/// What a PowerShell runs as it starts, after its profiles, given as `-Command` so there's no script
/// file for an execution policy to refuse and nothing typed into the terminal. It has no double
/// quotes, which the way arguments reach a Windows program would need escaped. Its `cd` moves its own location and leaves
/// the process's folder where it was, so nothing outside it could say where it has gone; this has the
/// prompt say it, which `announced_dir` reads. Whatever prompt its profiles set up is kept and still
/// run, so a themed prompt goes on working.
const POWERSHELL_PROMPT: &str = r#"$global:clankerPrompt = if (Test-Path function:\prompt) { (Get-Item function:\prompt).ScriptBlock } else { $null }
function global:prompt {
    $p = $ExecutionContext.SessionState.Path.CurrentFileSystemLocation.Path -replace '\\', '/'
    if (-not $p.StartsWith('/')) { $p = '/' + $p }
    $e = [char]27
    Write-Host -NoNewline ($e + ']7;file://' + $env:COMPUTERNAME + ($p -replace '%', '%25' -replace ' ', '%20') + [char]7)
    if ($global:clankerPrompt) { & $global:clankerPrompt } else { 'PS ' + (Get-Location) + '> ' }
}
"#;

/// The start of an OSC 7 sequence: a program saying which folder it is in, as terminals like this one
/// and iTerm have long used it.
const OSC_FOLDER: &[u8] = b"\x1b]7;";

/// Where a folder was first said in what a shell just wrote, along with how far was read to find it.
/// One that never ends costs nothing: the caller keeps the tail and looks again with the next read.
fn next_folder(bytes: &[u8]) -> (Option<PathBuf>, usize) {
    let mut read = 0;
    let mut found = None;
    while let Some(at) = bytes[read..].windows(OSC_FOLDER.len()).position(|w| w == OSC_FOLDER) {
        let body = read + at + OSC_FOLDER.len();
        // Its end is a bell, or an escape (which starts the `\` that some send).
        match bytes[body..].iter().position(|b| *b == 7 || *b == 27) {
            Some(stop) => {
                let text = String::from_utf8_lossy(&bytes[body..body + stop]);
                read = body + stop + 1;
                if let Some(dir) = announced_dir(&text) {
                    found = Some(dir);
                }
            }
            // Still on its way: leave it for the next read of output.
            None => return (found, read + at),
        }
    }
    (found, read)
}

/// The folder an OSC 7 sequence announces, `file://<host>/<path>`: the host part is noise, and a
/// Windows path arrives with a slash in front of its drive, which `paths::from_input` undoes.
fn announced_dir(url: &str) -> Option<PathBuf> {
    let rest = url.strip_prefix("file://")?;
    let path = rest.get(rest.find('/')?..)?;
    let decoded = percent_encoding::percent_decode_str(path).decode_utf8_lossy().into_owned();
    let dir = crate::paths::from_input(&decoded);
    (!dir.as_os_str().is_empty()).then_some(dir)
}

#[derive(Clone)]
enum Event {
    Data(Bytes),
    Exit,
}

struct Output {
    replay: VecDeque<u8>,
    exited: bool,
}

pub struct Terminal {
    pub id: String,
    pub owner: String,
    pub shell: String,
    /// The chat or project whose "last folder" this shell's moves feed; empty when it's nobody's.
    remember: String,
    /// Its process, to ask the operating system where it is working.
    pid: Option<u32>,
    /// Where it is working, as of the last time that was asked (`locate`).
    cwd: RwLock<PathBuf>,
    /// The folder its prompt last said, for shells whose `cd` the operating system can't see.
    announced: Mutex<Option<PathBuf>>,
    /// The end of the last read of output, where a folder announcement may have been cut in two.
    tail: Mutex<Vec<u8>>,
    folders: Arc<LastFolders>,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    output: Mutex<Output>,
    tx: broadcast::Sender<Event>,
    closed: AtomicBool,
}

impl Terminal {
    /// Adds output to the replay buffer and sends it to watchers, under one lock, so a view that
    /// attaches at the same moment sees each byte exactly once.
    fn push(&self, bytes: &[u8]) {
        {
            let mut out = self.output.lock().unwrap();
            out.replay.extend(bytes);
            let excess = out.replay.len().saturating_sub(REPLAY_BYTES);
            if excess > 0 {
                out.replay.drain(..excess);
            }
            let _ = self.tx.send(Event::Data(Bytes::copy_from_slice(bytes)));
        }
        // A shell that says where it has moved to is taken at its word, from then on.
        if let Some(dir) = self.heard(bytes) {
            *self.announced.lock().unwrap() = Some(dir.clone());
            self.settled(&dir);
        }
    }

    /// The folder this shell's output just announced, if any, holding on to the end of the read in
    /// case the announcement is split across two of them.
    fn heard(&self, bytes: &[u8]) -> Option<PathBuf> {
        let mut tail = self.tail.lock().unwrap();
        tail.extend_from_slice(bytes);
        let (found, read) = next_folder(&tail);
        if read > 0 {
            tail.drain(..read);
        }
        // What can't be the start of an announcement is dropped; a terminal writes far more than this.
        if tail.len() > OSC_FOLDER.len() + 4095 {
            let cut = tail.len() - (OSC_FOLDER.len() - 1);
            tail.drain(..cut);
        }
        found
    }

    /// Where the shell is working: what its prompt last said, since a PowerShell's `cd` leaves the
    /// operating system's view of it behind; failing that, what the operating system says.
    fn where_now(&self) -> Option<PathBuf> {
        if let Some(dir) = self.announced.lock().unwrap().clone() {
            return Some(dir);
        }
        self.pid.and_then(process_cwd)
    }

    /// Where the shell is working now, noted down for its chat or project when it has moved on.
    pub fn locate(&self) -> PathBuf {
        let Some(dir) = self.where_now() else {
            // The shell is gone: the last folder it was seen in is the answer.
            return self.folder();
        };
        self.settled(&dir);
        dir
    }

    /// Notes a folder the shell is working in, and keeps it for its chat or project, so the next
    /// terminal opened for them starts there.
    fn settled(&self, dir: &Path) {
        if *self.cwd.read().unwrap() != dir {
            *self.cwd.write().unwrap() = dir.to_path_buf();
        }
        if !self.remember.is_empty() && dir.is_dir() {
            self.folders.remember(&self.remember, dir);
        }
    }

    /// The folder it is in, as last found.
    pub fn folder(&self) -> PathBuf {
        self.cwd.read().unwrap().clone()
    }

    fn finish(&self, message: &str) {
        let mut out = self.output.lock().unwrap();
        if out.exited {
            return;
        }
        out.replay.extend(message.as_bytes());
        out.exited = true;
        let _ = self.tx.send(Event::Data(Bytes::copy_from_slice(message.as_bytes())));
        let _ = self.tx.send(Event::Exit);
    }

    pub fn exited(&self) -> bool {
        self.output.lock().unwrap().exited
    }

    pub fn write(&self, bytes: &[u8]) -> ApiResult<()> {
        let mut w = self.writer.lock().unwrap();
        let w = w.as_mut().ok_or_else(|| ApiError::bad("The terminal has closed."))?;
        w.write_all(bytes).and_then(|_| w.flush()).map_err(|e| ApiError::internal(e.to_string()))
    }

    pub fn resize(&self, cols: u16, rows: u16) -> ApiResult<()> {
        let m = self.master.lock().unwrap();
        if let Some(m) = m.as_ref() {
            m.resize(PtySize { rows: rows.clamp(2, 1000), cols: cols.clamp(2, 1000), pixel_width: 0, pixel_height: 0 })
                .map_err(|e| ApiError::internal(e.to_string()))?;
        }
        Ok(())
    }

    fn kill(&self) {
        self.closed.store(true, Ordering::Relaxed);
        let _ = self.killer.lock().unwrap().kill();
    }

    /// Everything so far, and a receiver for what comes next, with nothing lost or repeated between.
    fn attach(&self) -> (Bytes, Option<broadcast::Receiver<Event>>) {
        let out = self.output.lock().unwrap();
        let (a, b) = out.replay.as_slices();
        let mut replay = Vec::with_capacity(a.len() + b.len());
        replay.extend_from_slice(a);
        replay.extend_from_slice(b);
        let rx = if out.exited { None } else { Some(self.tx.subscribe()) };
        (Bytes::from(replay), rx)
    }
}

#[derive(Deserialize)]
pub struct OpenRequest {
    #[serde(default)]
    pub owner: String,
    pub shell: String,
    #[serde(default)]
    pub cols: Option<u16>,
    #[serde(default)]
    pub rows: Option<u16>,
    /// The chat or project the terminal belongs to: it starts where that one's last terminal left
    /// off, and where it leaves off is kept for the next. Empty for a terminal that's nobody's.
    #[serde(default)]
    pub remember: String,
}

#[derive(Serialize)]
pub struct TerminalInfo {
    pub id: String,
    /// The window it belongs to: empty for the desktop app's, or what a web version's browser calls itself.
    pub owner: String,
    pub shell: String,
    pub cwd: String,
    pub exited: bool,
}

pub struct Terminals {
    open: Mutex<HashMap<String, Arc<Terminal>>>,
    /// Where each chat or project's terminals were last working.
    folders: Arc<LastFolders>,
}

impl Terminals {
    /// Terminals for an app whose notes live in `data_dir`.
    pub fn new(data_dir: &Path) -> Self {
        Self {
            open: Mutex::new(HashMap::new()),
            folders: Arc::new(LastFolders::load(data_dir.join("terminals.json"))),
        }
    }

    pub fn get(&self, id: &str) -> ApiResult<Arc<Terminal>> {
        self.open.lock().unwrap().get(id).cloned().ok_or_else(|| ApiError::not_found("No such terminal."))
    }

    pub fn list(&self) -> Vec<TerminalInfo> {
        self.open
            .lock()
            .unwrap()
            .values()
            .map(|t| TerminalInfo { id: t.id.clone(), owner: t.owner.clone(), shell: t.shell.clone(), cwd: crate::paths::display(&t.folder()), exited: t.exited() })
            .collect()
    }

    pub fn open(&self, req: &OpenRequest, cwd: &Path) -> ApiResult<Arc<Terminal>> {
        if self.open.lock().unwrap().len() >= MAX_TERMINALS {
            return Err(ApiError::bad(format!("At most {MAX_TERMINALS} terminals can be open. Close one first.")));
        }
        let (program, args, git_bash) =
            command_for(&req.shell).ok_or_else(|| ApiError::not_found(format!("{} isn't installed on this computer.", req.shell)))?;
        // Where this chat or project's last terminal left off, when that folder is still there.
        let cwd = self.folders.start(&req.remember).unwrap_or_else(|| cwd.to_path_buf());
        // A PowerShell keeps its folder to itself, so it gets a prompt that says where it is.
        let hook = (req.shell == "powershell").then_some(["-NoExit", "-Command", POWERSHELL_PROMPT]);
        let size = PtySize { rows: req.rows.unwrap_or(24).clamp(2, 1000), cols: req.cols.unwrap_or(80).clamp(2, 1000), pixel_width: 0, pixel_height: 0 };
        let pair = native_pty_system().openpty(size).map_err(|e| ApiError::internal(format!("Couldn't open a terminal: {e}")))?;

        let mut cmd = CommandBuilder::new(&program);
        cmd.args(&args);
        cmd.args(hook.into_iter().flatten());
        cmd.cwd(&cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "Clanker");
        if git_bash {
            // A login shell would otherwise start in the home folder.
            cmd.env("CHERE_INVOKING", "1");
        }
        let mut child = pair.slave.spawn_command(cmd).map_err(|e| ApiError::internal(format!("Couldn't start {}: {e}", program.display())))?;
        drop(pair.slave);
        let reader = pair.master.try_clone_reader().map_err(|e| ApiError::internal(e.to_string()))?;
        let writer = pair.master.take_writer().map_err(|e| ApiError::internal(e.to_string()))?;
        let killer = child.clone_killer();
        let pid = child.process_id();

        let (tx, _) = broadcast::channel(1024);
        let term = Arc::new(Terminal {
            id: crate::auth::random_hex(12),
            owner: req.owner.clone(),
            shell: req.shell.clone(),
            remember: req.remember.clone(),
            pid,
            cwd: RwLock::new(cwd),
            announced: Mutex::new(None),
            tail: Mutex::new(Vec::new()),
            folders: self.folders.clone(),
            master: Mutex::new(Some(pair.master)),
            writer: Mutex::new(Some(writer)),
            killer: Mutex::new(killer),
            output: Mutex::new(Output { replay: VecDeque::new(), exited: false }),
            tx,
            closed: AtomicBool::new(false),
        });

        // Output, on a thread of its own: the pty's reader blocks.
        let t = term.clone();
        std::thread::spawn(move || {
            let mut reader = reader;
            let mut buf = [0u8; 16 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => t.push(&buf[..n]),
                }
            }
        });

        // The shell's end. On Windows the reader doesn't see the end of a pseudo-console's output
        // until the console is closed, so the console is closed here once the shell has exited.
        let t = term.clone();
        std::thread::spawn(move || {
            let status = child.wait();
            // Output the shell wrote just before exiting is still on its way through the console.
            std::thread::sleep(std::time::Duration::from_millis(200));
            let message = if t.closed.load(Ordering::Relaxed) {
                "\r\n\x1b[2m[Terminal closed]\x1b[0m\r\n".to_string()
            } else {
                match status {
                    Ok(s) if s.success() => "\r\n\x1b[2m[Process exited]\x1b[0m\r\n".to_string(),
                    Ok(s) => format!("\r\n\x1b[2m[Process exited with code {}]\x1b[0m\r\n", s.exit_code()),
                    Err(e) => format!("\r\n\x1b[2m[Process ended: {e}]\x1b[0m\r\n"),
                }
            };
            // The last folder it worked in is what the next terminal for its chat starts in, said
            // before the exit notice: whoever waits for that can then read the note.
            t.locate();
            t.finish(&message);
            t.writer.lock().unwrap().take();
            t.master.lock().unwrap().take();
        });

        self.open.lock().unwrap().insert(term.id.clone(), term.clone());
        Ok(term)
    }

    /// Ends the shell and forgets the terminal.
    pub fn close(&self, id: &str) -> bool {
        let term = self.open.lock().unwrap().remove(id);
        match term {
            Some(t) => {
                // While it's still there: this is the last chance to note where it got to.
                t.locate();
                t.kill();
                true
            }
            None => false,
        }
    }

    /// Ends every shell, when the app quits.
    pub fn close_all(&self) {
        let all: Vec<_> = self.open.lock().unwrap().drain().map(|(_, t)| t).collect();
        for t in all {
            t.kill();
        }
    }
}

/// What a view tells its terminal: a new size, or how many bytes of output it has drawn since the last
/// time it said.
#[derive(Deserialize)]
struct Said {
    #[serde(default)]
    resize: Option<(u16, u16)>,
    #[serde(default)]
    drawn: usize,
}

/// Runs a view's socket. Binary messages are the terminal's bytes, both ways. Text ones are JSON: from
/// the page as in `Said`; to it, `{ replay }` ahead of the history (its length, and the view starts
/// clean), `{ cwd }` when the shell has moved, and `{ exit: true }` at the end. The page needs the
/// history told apart since the queries in it (where's the cursor, what terminal is this) mustn't be
/// answered again into the live shell.
pub async fn serve(term: Arc<Terminal>, socket: WebSocket) {
    let (mut out, mut inbox) = socket.split();
    let unread = Arc::new(AtomicUsize::new(0));
    let caught_up = Arc::new(Notify::new());
    // Something happened since the folder was last looked up: only then can it have changed.
    let stirred = Arc::new(AtomicBool::new(true));

    let listen = {
        let (term, unread, caught_up) = (term.clone(), unread.clone(), caught_up.clone());
        async move {
            while let Some(Ok(message)) = inbox.next().await {
                match message {
                    // Waited for, so keys go in in the order they were pressed; off the async threads,
                    // since a shell that isn't reading blocks the write.
                    Message::Binary(keys) => {
                        let t = term.clone();
                        let _ = tokio::task::spawn_blocking(move || t.write(&keys)).await;
                    }
                    Message::Text(text) => {
                        let Ok(said) = serde_json::from_str::<Said>(&text) else { continue };
                        if let Some((cols, rows)) = said.resize {
                            let _ = term.resize(cols, rows);
                        }
                        if said.drawn > 0 {
                            // Only this side takes from it, so it can't have shrunk in between.
                            unread.fetch_sub(said.drawn.min(unread.load(Ordering::SeqCst)), Ordering::SeqCst);
                            caught_up.notify_one();
                        }
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
        }
    };

    let speak = async move {
        let mut told = String::new();
        let mut look = tokio::time::interval(std::time::Duration::from_millis(700));
        look.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        // Again from the history when the view fell so far behind that output was dropped: a screen
        // with a hole in it stays garbled.
        'attach: loop {
            let (replay, rx) = term.attach();
            out.send(Message::Text(serde_json::json!({ "replay": replay.len() }).to_string().into())).await?;
            unread.fetch_add(replay.len(), Ordering::SeqCst);
            if !replay.is_empty() {
                out.send(Message::Binary(replay)).await?;
            }
            let Some(mut rx) = rx else { break };
            loop {
                let ready = unread.load(Ordering::SeqCst) < WINDOW_BYTES;
                tokio::select! {
                    event = rx.recv(), if ready => {
                        let mut data = match event {
                            Ok(Event::Data(b)) => b,
                            Ok(Event::Exit) | Err(broadcast::error::RecvError::Closed) => break 'attach,
                            Err(broadcast::error::RecvError::Lagged(_)) => continue 'attach,
                        };
                        // Whatever else is waiting goes along.
                        let mut end = false;
                        let mut behind = false;
                        let mut more = Vec::new();
                        while data.len() + more.len() < MESSAGE_BYTES {
                            match rx.try_recv() {
                                Ok(Event::Data(b)) => more.extend_from_slice(&b),
                                Ok(Event::Exit) => { end = true; break }
                                Err(broadcast::error::TryRecvError::Lagged(_)) => { behind = true; break }
                                Err(_) => break,
                            }
                        }
                        if behind {
                            continue 'attach;
                        }
                        if !more.is_empty() {
                            data = Bytes::from([&data[..], &more[..]].concat());
                        }
                        unread.fetch_add(data.len(), Ordering::SeqCst);
                        stirred.store(true, Ordering::Relaxed);
                        out.send(Message::Binary(data)).await?;
                        if end {
                            break 'attach;
                        }
                    }
                    _ = caught_up.notified(), if !ready => {}
                    _ = look.tick() => {
                        if !stirred.swap(false, Ordering::Relaxed) {
                            continue;
                        }
                        let t = term.clone();
                        let Ok(dir) = tokio::task::spawn_blocking(move || t.locate()).await else { continue };
                        let dir = crate::paths::display(&dir);
                        if dir != told {
                            out.send(Message::Text(serde_json::json!({ "cwd": dir }).to_string().into())).await?;
                            told = dir;
                        }
                    }
                }
            }
        }
        out.send(Message::Text(r#"{"exit":true}"#.into())).await?;
        out.close().await
    };

    tokio::select! {
        _ = listen => {}
        _ = speak => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A terminal's output from its start until it exits, as a view is sent it.
    fn stream(term: &Terminal) -> impl futures_util::Stream<Item = Bytes> {
        let (replay, rx) = term.attach();
        futures_util::stream::unfold((Some(replay), rx), |(replay, rx)| async move {
            if let Some(r) = replay {
                return Some((r, (None, rx)));
            }
            let mut rx = rx?;
            match rx.recv().await {
                Ok(Event::Data(b)) => Some((b, (None, Some(rx)))),
                _ => None,
            }
        })
    }

    /// A folder under the temp folder, new for this test.
    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("clanker-term-{}-{}", name, crate::auth::random_hex(6)));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn runs_a_shell_and_replays_its_output() {
        let terms = Terminals::new(&scratch("run"));
        let shell = if cfg!(windows) { "cmd" } else { "sh" };
        let t = terms.open(&OpenRequest { owner: String::new(), shell: shell.into(), cols: Some(80), rows: Some(24), remember: String::new() }, &std::env::temp_dir()).unwrap();
        let mut all = Vec::new();
        let mut s = Box::pin(stream(&t));
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(20);
        let mut sent = false;
        loop {
            // Windows' pseudo-console asks where the cursor is before it starts, as a terminal
            // (xterm.js in the app) answers; then the commands go in.
            let asked = all.windows(4).any(|w| w == b"\x1b[6n");
            if !sent && (asked || !cfg!(windows)) {
                if asked {
                    t.write(b"\x1b[1;1R").unwrap();
                }
                t.write(b"echo clanker-term-test\r\n").unwrap();
                t.write(b"exit\r\n").unwrap();
                sent = true;
            }
            match tokio::time::timeout_at(deadline, s.next()).await {
                Ok(Some(chunk)) => all.extend_from_slice(&chunk),
                _ => break,
            }
        }
        let text = String::from_utf8_lossy(&all);
        assert!(text.contains("clanker-term-test"), "output was: {text}");
        assert!(t.exited());
        // A view attaching afterwards gets the same history.
        let (replay, rx) = t.attach();
        assert!(String::from_utf8_lossy(&replay).contains("clanker-term-test"));
        assert!(rx.is_none());
        assert!(terms.close(&t.id));
    }

    /// Two paths for the same folder, however each was spelled: what a shell gives back for `cd` and
    /// what we handed it are rarely written the same way.
    fn same_folder(a: &Path, b: &Path) -> bool {
        match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
            (Ok(x), Ok(y)) => x == y,
            _ => false,
        }
    }

    /// A shell that moves on leaves that folder for the next terminal opened for the same chat, which
    /// is what the note kept in the app's folder says, and what the next one starts in.
    #[tokio::test]
    async fn keeps_where_a_shell_left_off_for_its_chat() {
        let data = scratch("keep");
        let start = data.join("start");
        let target = data.join("target");
        std::fs::create_dir_all(&start).unwrap();
        std::fs::create_dir_all(&target).unwrap();
        let terms = Terminals::new(&data);
        let shell = if cfg!(windows) { "cmd" } else { "sh" };
        let quote = if cfg!(windows) { '"' } else { '\'' };
        let open = |terms: &Terminals| {
            terms.open(&OpenRequest { owner: String::new(), shell: shell.into(), cols: Some(80), rows: Some(24), remember: "chat:keep-test".into() }, &start)
        };
        let t = open(&terms).unwrap();
        let mut all = Vec::new();
        let mut s = Box::pin(stream(&t));
        let mut sent = false;
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(20);
        let mut moved = false;
        while !moved && tokio::time::Instant::now() < deadline {
            // As above: Windows' pseudo-console asks where the cursor is and the shell waits on it.
            let asked = all.windows(4).any(|w| w == b"\x1b[6n");
            if !sent && (asked || !cfg!(windows)) {
                if asked {
                    t.write(b"\x1b[1;1R").unwrap();
                }
                t.write(format!("cd {quote}{}{quote}\r\n", target.display()).as_bytes()).unwrap();
                sent = true;
            }
            // Where it's working, asked the way the tab's name asks it.
            moved = same_folder(&t.locate(), &target);
            if moved {
                break;
            }
            if let Ok(Some(chunk)) = tokio::time::timeout(std::time::Duration::from_millis(100), s.next()).await {
                all.extend_from_slice(&chunk);
            }
        }
        assert!(moved, "the shell never moved to {}; output was {}", target.display(), String::from_utf8_lossy(&all));
        t.write(b"exit\r\n").unwrap();
        // The note is written as the shell ends, so give it that moment.
        let mut kept = None;
        for _ in 0..100 {
            kept = LastFolders::load(data.join("terminals.json")).start("chat:keep-test");
            if kept.is_some() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        let kept = kept.unwrap_or_default();
        assert!(same_folder(&kept, &target), "the folder it left off in wasn't kept: {}", kept.display());
        // And the next terminal for that chat goes there on its own, though it was asked for `start`.
        let again = open(&terms).unwrap();
        assert!(same_folder(&again.folder(), &target), "it started in {} instead", again.folder().display());
        assert!(terms.close(&again.id));
    }

    /// PowerShell's own way of saying where it has got to: the prompt the host points it at as it
    /// starts, whose announcements the host reads. Skipped where the computer has no PowerShell.
    #[tokio::test]
    async fn follows_where_powershell_has_gone() {
        if command_for("powershell").is_none() {
            eprintln!("no PowerShell or pwsh on this computer, so there's nothing to follow");
            return;
        }
        let data = scratch("ps");
        let start = data.join("start");
        let target = data.join("target");
        std::fs::create_dir_all(&start).unwrap();
        std::fs::create_dir_all(&target).unwrap();
        let terms = Terminals::new(&data);
        let t = terms
            .open(&OpenRequest { owner: String::new(), shell: "powershell".into(), cols: Some(100), rows: Some(30), remember: String::new() }, &start)
            .unwrap();
        let mut all = Vec::new();
        let mut s = Box::pin(stream(&t));
        let mut sent = false;
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(60);
        let mut moved = false;
        while !moved && tokio::time::Instant::now() < deadline {
            // The cd waits in the console's input until the prompt is up for it.
            let asked = all.windows(4).any(|w| w == b"\x1b[6n");
            if !sent && (asked || !cfg!(windows)) {
                if asked {
                    t.write(b"\x1b[1;1R").unwrap();
                }
                t.write(format!("cd '{}'\r\n", target.display()).as_bytes()).unwrap();
                sent = true;
            }
            moved = same_folder(&t.locate(), &target);
            if moved {
                break;
            }
            if let Ok(Some(chunk)) = tokio::time::timeout(std::time::Duration::from_millis(200), s.next()).await {
                all.extend_from_slice(&chunk);
            }
        }
        assert!(moved, "PowerShell never said it had moved to {}; output was {}", target.display(), String::from_utf8_lossy(&all));
        assert!(same_folder(&t.folder(), &target), "its tab would still name {}", t.folder().display());
        assert!(terms.close(&t.id));
    }

    /// A prompt's announcement of where it is, however the shell spells it and however the reads of
    /// output happen to cut it up.
    #[test]
    fn reads_a_folder_a_prompt_announced() {
        let said = |text: &[u8]| next_folder(text).0;
        assert_eq!(said(b"\x1b]7;file://HOST/home/me/work\x07$ ").as_deref(), Some(Path::new("/home/me/work")));
        assert_eq!(said(b"\x1b]7;file://HOST/home/me%20here\x07").as_deref(), Some(Path::new("/home/me here")));
        assert_eq!(said(b"nothing announced here"), None);
        // One that hasn't finished arriving is not read, and says where to take it up again.
        assert_eq!(said(b"x \x1b]7;file://HOST/home/me/wo"), None);
        assert_eq!(next_folder(b"x \x1b]7;file://HOST/home/me/wo").1, 2);
        #[cfg(windows)]
        assert_eq!(said(b"\x1b]7;file://HOST/C:/Users/me/work\x07").as_deref(), Some(Path::new("C:/Users/me/work")));
    }

    /// A folder that's gone isn't offered, so the terminal starts where the app starts things.
    #[test]
    fn forgets_a_folder_that_no_longer_exists() {
        let dir = scratch("gone");
        let file = dir.join("terminals.json");
        LastFolders::load(file.clone()).remember("chat:x", &dir);
        assert_eq!(LastFolders::load(file.clone()).start("chat:x").as_deref(), Some(dir.as_path()));
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(LastFolders::load(file).start("chat:x"), None);
    }
}
