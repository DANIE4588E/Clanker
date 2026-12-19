//! Running shell commands: the desktop's `run_shell`, and peers' commands on shared folders.
//! PowerShell on Windows, `sh` elsewhere. Output is capped, commands time out, and a running one
//! can be killed with its whole process tree.

use std::collections::HashMap;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::task::JoinHandle;

const MAX_OUTPUT: usize = 256 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecRequest {
    pub id: String,
    pub command: String,
    #[serde(default)]
    pub cwd: String,
    #[serde(default = "default_timeout")]
    pub timeout_ms: u64,
    #[serde(default)]
    pub env: HashMap<String, String>,
}

fn default_timeout() -> u64 {
    60_000
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecResult {
    pub stdout: String,
    pub stderr: String,
    /// -1 when the process was killed (timed out or stopped).
    pub exit_code: i32,
    pub timed_out: bool,
    pub truncated: bool,
}

/// Running commands by the caller's id, so they can be killed.
#[derive(Default)]
pub struct Processes {
    running: Mutex<HashMap<String, Run>>,
}

/// A command that is running: the pid `kill` signals, and whether a caller asked for it to be
/// killed. `run` keeps the flag after the map entry is gone, so it can tell a command it stopped
/// from one that exited on its own.
struct Run {
    pid: u32,
    killed: Arc<AtomicBool>,
}

/// Which shell commands run in, for tool descriptions.
pub fn shell_name() -> &'static str {
    if cfg!(windows) {
        "PowerShell"
    } else {
        "sh"
    }
}

/// The PATH commands run with. A macOS app opened from the Dock or Finder, or started at login,
/// gets launchd's minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin), in which `sh -c` finds neither
/// node, npx, git nor Homebrew's python3. So the user's login-shell PATH comes first, then the
/// inherited one, then the folders those tools install into. Other systems keep their PATH.
#[cfg(unix)]
fn path_env() -> std::ffi::OsString {
    let current = std::env::var_os("PATH").unwrap_or_default();
    #[cfg(target_os = "macos")]
    {
        merge_path(login_shell_path(), &current)
    }
    #[cfg(not(target_os = "macos"))]
    {
        current
    }
}

/// The PATH of the user's login shell ($SHELL, zsh when that isn't set), asked for once per run of
/// the app. A login shell and not an interactive one (-i), so reading .zshrc has no side effects.
/// It is given two seconds and then killed: a login shell reads files the user owns, and one of
/// them can block (a prompt, an unreachable network mount), which must not stall commands for
/// good. Empty when the shell can't be run, doesn't answer in time, or prints nothing that looks
/// like a PATH.
#[cfg(target_os = "macos")]
fn login_shell_path() -> &'static str {
    static LOGIN_PATH: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    LOGIN_PATH.get_or_init(|| {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
        // `printenv PATH` and not `printf %s "$PATH"`: fish keeps PATH as a list, and its "$PATH"
        // joins the entries with spaces.
        let spawned = std::process::Command::new(&shell)
            .args(["-l", "-c", "printenv PATH"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn();
        let mut child = match spawned {
            Ok(child) => child,
            Err(_) => return String::new(),
        };
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        let answered = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status.success(),
                Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
                _ => break false,
            }
        };
        if !answered {
            let _ = child.kill();
            let _ = child.wait();
            return String::new();
        }
        let mut bytes = Vec::new();
        let mut stdout = match child.stdout.take() {
            Some(stdout) => stdout,
            None => return String::new(),
        };
        if std::io::Read::read_to_end(&mut stdout, &mut bytes).is_err() {
            return String::new();
        }
        let path = String::from_utf8_lossy(&bytes);
        let path = path.trim();
        if path.contains('/') {
            path.to_string()
        } else {
            String::new()
        }
    })
    .as_str()
}

/// The login shell's PATH, then the inherited one, then the folders node, npx, git and python3 are
/// usually installed into (Homebrew on Apple silicon and Intel, cargo), each folder once.
#[cfg(target_os = "macos")]
fn merge_path(login: &str, current: &std::ffi::OsStr) -> std::ffi::OsString {
    use std::ffi::OsString;
    use std::os::unix::ffi::OsStringExt;
    use std::path::PathBuf;

    let cargo = std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".cargo").join("bin"));
    let usual = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/usr/local/sbin"].into_iter().map(PathBuf::from).chain(cargo);
    let mut dirs: Vec<PathBuf> = Vec::new();
    for dir in std::env::split_paths(login).chain(std::env::split_paths(current)).chain(usual) {
        // "/usr/local/bin/" and "/usr/local/bin" name one folder, so trailing slashes go before
        // the dedupe. Only slashes are trimmed, so "/" stays "/".
        let mut name = dir.into_os_string().into_vec();
        while name.len() > 1 && name.last() == Some(&b'/') {
            name.pop();
        }
        let dir = PathBuf::from(OsString::from_vec(name));
        if !dir.as_os_str().is_empty() && !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    std::env::join_paths(&dirs).unwrap_or_else(|_| current.to_os_string())
}

fn command_for(script: &str) -> Command {
    if cfg!(windows) {
        let mut c = Command::new("powershell.exe");
        // UTF-8 output, so non-ASCII text comes back intact.
        let wrapped = format!(
            "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; {script}"
        );
        c.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &wrapped]);
        #[cfg(windows)]
        {
            // No console window flashing up from the desktop app.
            c.creation_flags(0x0800_0000);
        }
        c
    } else {
        let mut c = Command::new("/bin/sh");
        c.args(["-c", script]);
        // A macOS app started from the Dock or Finder has launchd's minimal PATH, so the tools a
        // command calls (node, npx, git, Homebrew's python3) wouldn't be found without this. It
        // covers standard installs such as Homebrew and rustup; nvm and volta keep a shell-managed
        // PATH in an interactive rc file (.zshrc), which a login shell doesn't read, so their
        // node is only found when PATH already leads there. A request's own env is applied over
        // this in `run`, so it can still set PATH itself.
        #[cfg(unix)]
        {
            let path = path_env();
            if !path.is_empty() {
                c.env("PATH", path);
            }
        }
        #[cfg(unix)]
        unsafe {
            // Its own session and process group, so `kill_tree` can signal the shell and
            // everything it started with one negative pid. Failing to get one is an error, as a
            // shell in this process's group would be killed along with Clanker.
            c.pre_exec(|| {
                if libc::setsid() == -1 {
                    Err(std::io::Error::last_os_error())
                } else {
                    Ok(())
                }
            });
        }
        c
    }
}

/// Windows PowerShell 5.1 turns each line a program writes to stderr (git's progress, npm's
/// notices) into an error record when it's redirected or comes from a script such as npx.ps1:
/// "git : <line>", then "At line:1 char:1", the code, CategoryInfo and "NativeCommandError".
/// That reads as a failure when the command worked, so each such record goes back to its line.
fn unwrap_native_errors(text: &str) -> String {
    if !text.contains("NativeCommandError") {
        return text.to_string();
    }
    let lines: Vec<&str> = text.split('\n').collect();
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        let record = line.find(" : ").and_then(|colon| {
            let at = lines.get(i + 1)?.trim_end_matches('\r');
            if !(at.starts_with("At ") && at.contains(" char:")) {
                return None;
            }
            // The code and the CategoryInfo, each "+ ..." (indented or not), up to the error id.
            let mut j = i + 2;
            while j < lines.len() && j < i + 14 {
                let t = lines[j].trim();
                if t.starts_with("+ FullyQualifiedErrorId") {
                    return t.ends_with("NativeCommandError").then_some((colon, j));
                }
                if !(t.starts_with('+') || lines[j].starts_with(' ')) {
                    return None;
                }
                j += 1;
            }
            None
        });
        match record {
            Some((colon, end)) => {
                let message = &line[colon + 3..];
                out.push(message.trim_end_matches('\r').trim_end().to_string());
                i = end + 1;
                // PowerShell follows a record with a line holding one space.
                if lines.get(i).is_some_and(|l| l.trim().is_empty() && !l.is_empty()) {
                    i += 1;
                }
            }
            None => {
                out.push(line.to_string());
                i += 1;
            }
        }
    }
    out.join("\n")
}

/// What a reader has kept so far: the bytes, and whether more came than MAX_OUTPUT holds. The
/// reader task and `run` share it, so a wait that is cut short still reports what was read.
#[derive(Default)]
struct Output {
    read: Mutex<(Vec<u8>, bool)>,
}

impl Output {
    /// Keep a chunk, up to MAX_OUTPUT bytes in all, and note whether anything was dropped.
    fn push(&self, chunk: &[u8]) {
        let mut read = self.read.lock().unwrap();
        let (bytes, truncated) = &mut *read;
        let room = MAX_OUTPUT.saturating_sub(bytes.len());
        bytes.extend_from_slice(&chunk[..chunk.len().min(room)]);
        *truncated |= chunk.len() > room;
    }

    fn take(&self) -> (Vec<u8>, bool) {
        std::mem::take(&mut *self.read.lock().unwrap())
    }
}

async fn read_capped<R: tokio::io::AsyncRead + Unpin>(mut r: R, output: Arc<Output>) {
    let mut buf = [0u8; 16 * 1024];
    loop {
        match r.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => output.push(&buf[..n]),
        }
    }
}

/// Waits for a reader to finish. Once the command was killed, the reader gets two seconds and no
/// more: a grandchild that left the process group keeps the pipes open until it exits itself,
/// which can be long after the shell it came from is gone. What the reader read by then is kept,
/// so a command that was stopped still shows its output. A command that exited on its own is read
/// to the end, so none of its output is lost.
async fn reader_output(mut task: JoinHandle<()>, output: &Output, bounded: bool) -> (Vec<u8>, bool) {
    if !bounded {
        let _ = task.await;
    } else if tokio::time::timeout(Duration::from_secs(2), &mut task).await.is_err() {
        task.abort();
    }
    output.take()
}

/// Whether the status is a process that was ended by a signal rather than exiting on its own.
/// Nothing but a signal gives a status no exit code, and a process that started others may have
/// left one holding its pipes open.
#[cfg(unix)]
fn signalled(status: &std::process::ExitStatus) -> bool {
    use std::os::unix::process::ExitStatusExt;
    status.signal().is_some()
}

/// Windows has no signal statuses: a process there always exits with a code.
#[cfg(not(unix))]
fn signalled(_: &std::process::ExitStatus) -> bool {
    false
}

fn kill_tree(pid: u32) {
    if cfg!(windows) {
        let mut c = std::process::Command::new("taskkill");
        c.args(["/T", "/F", "/PID", &pid.to_string()]).stdout(Stdio::null()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(0x0800_0000);
        }
        let _ = c.status();
    } else {
        // Commands run in their own session (see `command_for`), so the shell's pid is also its
        // process group id: a negative pid signals every process in the group. pid 0 would signal
        // this process's own group, so it is never passed on. getpgid(pid) == pid asks whether
        // that number is still the leader of the group it names: it answers -1 for a process that
        // is gone, and another group's id when the number now belongs to a process that is not a
        // group leader. That excludes most reused pids, but not a number reused by a process that
        // leads a group of its own, so the check narrows the window rather than closing it. On the
        // timeout path there is no window: the child has not been reaped yet, so its pid cannot
        // have been given to anyone else. In `Processes::kill` there is one: the child can exit
        // and be reaped before the entry for it is removed, so the number can be reused in the
        // gap before the signal is sent.
        #[cfg(unix)]
        {
            if pid != 0 && unsafe { libc::getpgid(pid as i32) } == pid as i32 {
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGKILL);
                }
            }
        }
        #[cfg(not(unix))]
        {
            let _ = std::process::Command::new("kill").args(["-9", &pid.to_string()]).status();
        }
    }
}

impl Processes {
    pub async fn run(&self, req: ExecRequest, cwd: &Path) -> std::io::Result<ExecResult> {
        let mut cmd = command_for(&req.command);
        cmd.current_dir(cwd)
            .envs(&req.env)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = cmd.spawn()?;
        let pid = child.id().unwrap_or(0);
        let killed = Arc::new(AtomicBool::new(false));
        self.running.lock().unwrap().insert(req.id.clone(), Run { pid, killed: Arc::clone(&killed) });
        let stdout_out = Arc::new(Output::default());
        let stderr_out = Arc::new(Output::default());
        let stdout = tokio::spawn(read_capped(child.stdout.take().unwrap(), Arc::clone(&stdout_out)));
        let stderr = tokio::spawn(read_capped(child.stderr.take().unwrap(), Arc::clone(&stderr_out)));
        let timeout = Duration::from_millis(req.timeout_ms.clamp(1000, 3 * 60 * 60 * 1000));
        let (exit_code, timed_out, by_signal) = match tokio::time::timeout(timeout, child.wait()).await {
            Ok(Ok(status)) => (status.code().unwrap_or(-1), false, signalled(&status)),
            Ok(Err(_)) => (-1, false, false),
            Err(_) => {
                kill_tree(pid);
                let _ = child.kill().await;
                (-1, true, false)
            }
        };
        self.running.lock().unwrap().remove(&req.id);
        // A command that was killed, by this timeout, by a caller's `kill` or by a signal from
        // elsewhere, may have left a grandchild holding its pipes open, so its readers are given
        // only so long to finish. One that exited on its own is read to the end, even when it
        // failed: a non-zero exit says nothing about the pipes.
        let bounded = timed_out || by_signal || killed.load(Ordering::SeqCst);
        let (out, t1) = reader_output(stdout, &stdout_out, bounded).await;
        let (err, t2) = reader_output(stderr, &stderr_out, bounded).await;
        let (stdout, stderr) = (String::from_utf8_lossy(&out).into_owned(), String::from_utf8_lossy(&err).into_owned());
        let (stdout, stderr) = if cfg!(windows) { (unwrap_native_errors(&stdout), unwrap_native_errors(&stderr)) } else { (stdout, stderr) };
        Ok(ExecResult {
            stdout,
            stderr,
            exit_code,
            timed_out,
            truncated: t1 || t2,
        })
    }

    pub fn kill(&self, id: &str) -> bool {
        let run = {
            let mut running = self.running.lock().unwrap();
            let run = running.remove(id);
            if let Some(run) = &run {
                // Set under the lock, so `run` cannot see the entry gone and still read the flag
                // as unset: it takes the same lock after its child is waited for.
                run.killed.store(true, Ordering::SeqCst);
            }
            run
        };
        match run {
            Some(run) if run.pid != 0 => {
                kill_tree(run.pid);
                true
            }
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unwraps_native_command_errors() {
        let text = "powershell.exe : npm notice run clanker@1.0.0 npx\r\nAt line:1 char:344\r\n+ ... \"---\"; $x = powershell.exe -NoProfile -Command \"npx tsc --version\" 2> ...\r\n+                 ~~~~~~~~~~~~~~~~~~~~~~~~~\r\n    + CategoryInfo          : NotSpecified: (npm notice run clanker@1.0.0 npx:String) [], RemoteException\r\n    + FullyQualifiedErrorId : NativeCommandError\r\n \r\nnpm notice run tsc --version\r\n";
        assert_eq!(unwrap_native_errors(text), "npm notice run clanker@1.0.0 npx\nnpm notice run tsc --version\r\n");
        // A real PowerShell error stays as it is.
        let real = "Get-Item : Cannot find path 'x' because it does not exist.\nAt line:1 char:1\n+ Get-Item x\n+ ~~~~~~~~~~\n    + CategoryInfo          : ObjectNotFound: (x:String) [Get-Item], ItemNotFoundException\n    + FullyQualifiedErrorId : PathNotFound,Microsoft.PowerShell.Commands.GetItemCommand\n";
        assert_eq!(unwrap_native_errors(real), real);
        assert_eq!(unwrap_native_errors("plain : text\n"), "plain : text\n");
    }

    #[tokio::test]
    async fn runs_and_times_out() {
        let p = Processes::default();
        let dir = std::env::temp_dir();
        let r = p
            .run(ExecRequest { id: "a".into(), command: "echo hi".into(), cwd: String::new(), timeout_ms: 30_000, env: HashMap::new() }, &dir)
            .await
            .unwrap();
        assert_eq!(r.stdout.trim(), "hi");
        assert_eq!(r.exit_code, 0);
        let sleep = if cfg!(windows) { "Start-Sleep -Seconds 20" } else { "sleep 20" };
        let r = p
            .run(ExecRequest { id: "b".into(), command: sleep.into(), cwd: String::new(), timeout_ms: 1000, env: HashMap::new() }, &dir)
            .await
            .unwrap();
        assert!(r.timed_out);
    }

    #[tokio::test]
    async fn a_bounded_reader_keeps_what_it_read() {
        // The writer stays open, so the reader never reaches the end of its input: the bounded
        // wait gives up after two seconds and still reports the bytes it had by then.
        let (mut writer, reader) = tokio::io::duplex(64);
        let output = Arc::new(Output::default());
        let task = tokio::spawn(read_capped(reader, Arc::clone(&output)));
        tokio::io::AsyncWriteExt::write_all(&mut writer, b"partial").await.unwrap();
        let (bytes, truncated) = reader_output(task, &output, true).await;
        assert_eq!(String::from_utf8_lossy(&bytes), "partial");
        assert!(!truncated);
        drop(writer);
    }

    #[tokio::test]
    async fn a_stopped_command_returns_with_the_output_it_had() {
        let p = Arc::new(Processes::default());
        let dir = std::env::temp_dir();
        let marker = dir.join(format!("clanker-exec-stopped-{}", std::process::id()));
        let _ = std::fs::remove_file(&marker);
        let at = marker.display();
        // Prints a line, touches the marker, then keeps running until it is stopped.
        let command = if cfg!(windows) {
            format!("Write-Output started; New-Item -ItemType File -Path '{at}' | Out-Null; Start-Sleep -Seconds 30")
        } else {
            format!("echo started; touch '{at}'; sleep 30")
        };
        let req = ExecRequest { id: "stop".into(), command, cwd: String::new(), timeout_ms: 60_000, env: HashMap::new() };
        let running = {
            let p = Arc::clone(&p);
            let dir = dir.clone();
            tokio::spawn(async move { p.run(req, &dir).await.unwrap() })
        };
        // Stop the command once it has printed.
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while !marker.exists() {
            assert!(std::time::Instant::now() < deadline, "the command never got going");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(p.kill("stop"));
        let r = tokio::time::timeout(Duration::from_secs(10), running).await.expect("a stopped command never returned").unwrap();
        let _ = std::fs::remove_file(&marker);
        assert!(!r.timed_out);
        // Not 0: a signal leaves no exit code, and taskkill ends the process with 1.
        assert_ne!(r.exit_code, 0);
        assert_eq!(r.stdout.trim(), "started");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn merges_paths_without_trailing_slash_duplicates() {
        let merged = merge_path("/opt/homebrew/bin/:/usr/local/bin", std::ffi::OsStr::new("/opt/homebrew/bin/:/usr/bin"));
        let dirs: Vec<String> = std::env::split_paths(&merged).map(|d| d.to_string_lossy().into_owned()).collect();
        // The login shell's trailing slash doesn't give the folder a second place.
        assert_eq!(dirs[..3].iter().map(String::as_str).collect::<Vec<_>>(), ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]);
        assert_eq!(dirs.iter().filter(|d| *d == "/opt/homebrew/bin").count(), 1);
    }
}
