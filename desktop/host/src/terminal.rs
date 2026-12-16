//! Interactive terminals for the desktop app's workbench: cmd, PowerShell and bash (Git Bash or
//! WSL on Windows) in a pseudo-console, as a terminal app would run them.
//!
//! A terminal outlives the view showing it. Its output goes to a replay buffer as well as to
//! whoever is watching, so a view that comes back (the pane was split, the sidebar reopened, the page
//! reloaded) picks up the session with its history. The page reads output as one long streamed
//! response and sends keystrokes and size changes as small requests.

use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use axum::body::Bytes;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

use crate::{ApiError, ApiResult};

/// How much output a terminal keeps for views that attach later.
const REPLAY_BYTES: usize = 512 * 1024;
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
    pub cwd: PathBuf,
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
        let mut out = self.output.lock().unwrap();
        out.replay.extend(bytes);
        let excess = out.replay.len().saturating_sub(REPLAY_BYTES);
        if excess > 0 {
            out.replay.drain(..excess);
        }
        let _ = self.tx.send(Event::Data(Bytes::copy_from_slice(bytes)));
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

#[derive(Default)]
pub struct Terminals {
    open: Mutex<HashMap<String, Arc<Terminal>>>,
}

impl Terminals {
    pub fn get(&self, id: &str) -> ApiResult<Arc<Terminal>> {
        self.open.lock().unwrap().get(id).cloned().ok_or_else(|| ApiError::not_found("No such terminal."))
    }

    pub fn list(&self) -> Vec<TerminalInfo> {
        self.open
            .lock()
            .unwrap()
            .values()
            .map(|t| TerminalInfo { id: t.id.clone(), owner: t.owner.clone(), shell: t.shell.clone(), cwd: crate::paths::display(&t.cwd), exited: t.exited() })
            .collect()
    }

    pub fn open(&self, req: &OpenRequest, cwd: &Path) -> ApiResult<Arc<Terminal>> {
        if self.open.lock().unwrap().len() >= MAX_TERMINALS {
            return Err(ApiError::bad(format!("At most {MAX_TERMINALS} terminals can be open. Close one first.")));
        }
        let (program, args, git_bash) =
            command_for(&req.shell).ok_or_else(|| ApiError::not_found(format!("{} isn't installed on this computer.", req.shell)))?;
        let size = PtySize { rows: req.rows.unwrap_or(24).clamp(2, 1000), cols: req.cols.unwrap_or(80).clamp(2, 1000), pixel_width: 0, pixel_height: 0 };
        let pair = native_pty_system().openpty(size).map_err(|e| ApiError::internal(format!("Couldn't open a terminal: {e}")))?;

        let mut cmd = CommandBuilder::new(&program);
        cmd.args(&args);
        cmd.cwd(cwd);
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

        let (tx, _) = broadcast::channel(1024);
        let term = Arc::new(Terminal {
            id: crate::auth::random_hex(12),
            owner: req.owner.clone(),
            shell: req.shell.clone(),
            cwd: cwd.to_path_buf(),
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

/// A terminal's output as a byte stream: its history first, then what it writes until it exits.
/// Also the history's length, so the page can tell the replay from what's new: replayed queries
/// (where's the cursor, what terminal is this) mustn't be answered again into the live shell.
pub fn stream(term: &Terminal) -> (usize, impl futures_util::Stream<Item = Result<Bytes, std::io::Error>> + Send + 'static) {
    let (replay, rx) = term.attach();
    let len = replay.len();
    let replay = (len > 0).then_some(replay);
    (len, futures_util::stream::unfold((replay, rx), |(replay, rx)| async move {
        if let Some(r) = replay {
            return Some((Ok(r), (None, rx)));
        }
        let mut rx = rx?;
        loop {
            match rx.recv().await {
                Ok(Event::Data(b)) => return Some((Ok(b), (None, Some(rx)))),
                Ok(Event::Exit) | Err(broadcast::error::RecvError::Closed) => return None,
                // A watcher that fell far behind skips ahead rather than stalling the terminal.
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
            }
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::StreamExt;

    #[tokio::test]
    async fn runs_a_shell_and_replays_its_output() {
        let terms = Terminals::default();
        let shell = if cfg!(windows) { "cmd" } else { "sh" };
        let t = terms.open(&OpenRequest { owner: String::new(), shell: shell.into(), cols: Some(80), rows: Some(24) }, &std::env::temp_dir()).unwrap();
        let mut all = Vec::new();
        let mut s = Box::pin(stream(&t).1);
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
                Ok(Some(Ok(chunk))) => all.extend_from_slice(&chunk),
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
        // And is told how much of what it's sent is that history.
        assert_eq!(stream(&t).0, replay.len());
        assert!(terms.close(&t.id));
    }
}
