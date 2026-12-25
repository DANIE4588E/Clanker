//! Running shell commands: the desktop's `run_shell`, and peers' commands on shared folders.
//! PowerShell on Windows, `sh` elsewhere. Output is capped, commands time out, and a running one
//! can be killed with its whole process tree.

use std::collections::HashMap;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::task::JoinHandle;

const MAX_OUTPUT: usize = 256 * 1024;

/// How much of the latest output of a command still running can be looked at (see `Processes::peek`).
const TAIL: usize = 8 * 1024;

/// How long a command whose shell has exited waits for the rest of its output. What the shell and
/// the programs it waited for wrote is already in the pipes and takes no time to read; past this,
/// only something it left running (a server, `adb`'s daemon) is holding them open.
const LEFT_OPEN_GRACE: Duration = Duration::from_secs(3);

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
    /// The command finished but left a program running that still holds its output open.
    pub left_open: bool,
}

/// Running commands by the caller's id, so they can be killed.
#[derive(Default)]
pub struct Processes {
    running: Mutex<HashMap<String, Run>>,
}

/// A command that is running: the processes `kill` ends, and whether a caller asked for that, so
/// `run` can tell a command that was stopped from one that exited on its own.
struct Run {
    tree: Arc<Tree>,
    killed: Arc<AtomicBool>,
    started: Instant,
    stdout: Arc<Output>,
    stderr: Arc<Output>,
}

/// The latest output of a command that is still running.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Peek {
    pub stdout: String,
    pub stderr: String,
    /// How long ago it last wrote anything, or started if it hasn't.
    pub quiet_ms: u64,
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

/// Run after every PowerShell command, to settle the exit code. PowerShell exits with 1 when its
/// last statement left `$?` false, which a program's stderr does whenever it is redirected into a
/// pipe (`cargo test 2>&1 | Select-Object -Last 40`), even when the program exited with 0. In that
/// one case this counts as success; any other failure is put back by a lookup that finds nothing.
/// It doesn't call `exit`, which would drop a table PowerShell hasn't printed yet. It starts on its
/// own line, as the command may end in a comment.
const POWERSHELL_EXIT: &str = r#"
if (-not $? -and -not ($LASTEXITCODE -eq 0 -and $Error.Count -and "$($Error[0].FullyQualifiedErrorId)" -like 'NativeCommandError*')) { Get-Item -LiteralPath '\\.\clanker:none' -ErrorAction Ignore }"#;

fn command_for(script: &str) -> Command {
    if cfg!(windows) {
        let mut c = Command::new("powershell.exe");
        // UTF-8 output, so non-ASCII text comes back intact. Get-Content would otherwise read files
        // without a byte order mark as the system's ANSI code page; one with a mark still goes by it.
        let wrapped = format!(
            "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; $PSDefaultParameterValues['Get-Content:Encoding']='UTF8'; $ProgressPreference='SilentlyContinue'; {script}{POWERSHELL_EXIT}"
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
    /// The end of everything written, also past MAX_OUTPUT, and when the last of it came.
    tail: Mutex<(Vec<u8>, Option<Instant>)>,
}

impl Output {
    /// Keep a chunk, up to MAX_OUTPUT bytes in all, and note whether anything was dropped.
    fn push(&self, chunk: &[u8]) {
        let mut read = self.read.lock().unwrap();
        let (bytes, truncated) = &mut *read;
        let room = MAX_OUTPUT.saturating_sub(bytes.len());
        bytes.extend_from_slice(&chunk[..chunk.len().min(room)]);
        *truncated |= chunk.len() > room;
        drop(read);
        let mut tail = self.tail.lock().unwrap();
        let (bytes, at) = &mut *tail;
        bytes.extend_from_slice(chunk);
        let over = bytes.len().saturating_sub(TAIL);
        bytes.drain(..over);
        *at = Some(Instant::now());
    }

    /// The latest output, and when it came.
    fn latest(&self) -> (String, Option<Instant>) {
        let tail = self.tail.lock().unwrap();
        (String::from_utf8_lossy(&tail.0).into_owned(), tail.1)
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

/// Waits for a reader to finish, until `deadline` and no longer: a process that outlives the shell
/// keeps the pipes open until it exits itself, which can be never. What was read by then is kept.
/// Returns that, and whether the pipe was still open. The reader then goes on emptying the pipe, so
/// a program left running doesn't fail or block when it writes.
async fn reader_output(mut task: JoinHandle<()>, output: &Output, deadline: tokio::time::Instant) -> (Vec<u8>, bool, bool) {
    let open = tokio::time::timeout_at(deadline, &mut task).await.is_err();
    let (bytes, truncated) = output.take();
    (bytes, truncated, open)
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

/// Ends a process and those it started, found by their parents' ids: ones whose parent has exited
/// are missed on Windows (see `Tree`).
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
        // gap before the signal is sent (`Tree::exited` narrows it).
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

/// A Windows job object holding a command's shell and everything started from it, whichever of them
/// are still running. Closing it ends nothing: a program the command left open on purpose stays.
#[cfg(windows)]
struct Job(std::os::windows::io::OwnedHandle);

#[cfg(windows)]
impl Job {
    /// None when the process can't be put in one.
    fn holding(child: &tokio::process::Child) -> Option<Job> {
        use std::os::windows::io::{FromRawHandle, OwnedHandle};
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_BREAKAWAY_OK,
        };
        let process = HANDLE(child.raw_handle()?);
        unsafe {
            let job = CreateJobObjectW(None, None).ok()?;
            let owned = OwnedHandle::from_raw_handle(job.0);
            // Programs that ask to leave their parent's job would otherwise fail to start.
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_BREAKAWAY_OK;
            let size = std::mem::size_of_val(&limits) as u32;
            SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits as *const _ as *const _, size).ok()?;
            AssignProcessToJobObject(job, process).ok()?;
            Some(Job(owned))
        }
    }

    fn end(&self) -> bool {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{Foundation::HANDLE, System::JobObjects::TerminateJobObject};
        unsafe { TerminateJobObject(HANDLE(self.0.as_raw_handle()), 1) }.is_ok()
    }
}

/// A command's shell and what it started, to be ended together.
struct Tree {
    pid: u32,
    /// The shell has exited and been waited for, so its pid may be another process's by now.
    exited: AtomicBool,
    #[cfg(windows)]
    job: Option<Job>,
}

impl Tree {
    fn of(child: &tokio::process::Child) -> Tree {
        Tree {
            pid: child.id().unwrap_or(0),
            exited: AtomicBool::new(false),
            #[cfg(windows)]
            job: Job::holding(child),
        }
    }

    /// Whether there was anything it could end.
    fn end(&self) -> bool {
        #[cfg(windows)]
        if self.job.as_ref().is_some_and(Job::end) {
            return true;
        }
        if self.pid == 0 || self.exited.load(Ordering::SeqCst) {
            return false;
        }
        kill_tree(self.pid);
        true
    }
}

/// A command's place among the running ones, for as long as `run` works on it. Dropped before
/// `finished` is set, the request was abandoned (its caller hung up), and nobody is left to stop
/// the command: it ends with its children, which dropping the shell alone would leave running.
struct Entry<'a> {
    processes: &'a Processes,
    id: String,
    tree: Arc<Tree>,
    finished: bool,
}

impl Drop for Entry<'_> {
    fn drop(&mut self) {
        self.processes.running.lock().unwrap().remove(&self.id);
        if !self.finished {
            self.tree.end();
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
        // On a thread for blocking work: starting a program takes a while on Windows (a virus scanner
        // looks at it first), and requests waiting on the same async thread would wait along. Dropped
        // meanwhile, the child is killed as it's handed back.
        let (mut child, tree) = tokio::task::spawn_blocking(move || cmd.spawn().map(|child| {
            let tree = Arc::new(Tree::of(&child));
            (child, tree)
        }))
        .await
        .map_err(std::io::Error::other)??;
        let killed = Arc::new(AtomicBool::new(false));
        let stdout_out = Arc::new(Output::default());
        let stderr_out = Arc::new(Output::default());
        self.running.lock().unwrap().insert(
            req.id.clone(),
            Run {
                tree: Arc::clone(&tree),
                killed: Arc::clone(&killed),
                started: Instant::now(),
                stdout: Arc::clone(&stdout_out),
                stderr: Arc::clone(&stderr_out),
            },
        );
        // After `child`, so it's dropped first: the shell must still be there to find its children by.
        let mut entry = Entry { processes: self, id: req.id.clone(), tree: Arc::clone(&tree), finished: false };
        let stdout = tokio::spawn(read_capped(child.stdout.take().unwrap(), Arc::clone(&stdout_out)));
        let stderr = tokio::spawn(read_capped(child.stderr.take().unwrap(), Arc::clone(&stderr_out)));
        let timeout = Duration::from_millis(req.timeout_ms.clamp(1000, 3 * 60 * 60 * 1000));
        let (exit_code, timed_out, by_signal) = match tokio::time::timeout(timeout, child.wait()).await {
            Ok(Ok(status)) => (status.code().unwrap_or(-1), false, signalled(&status)),
            Ok(Err(_)) => (-1, false, false),
            Err(_) => {
                tree.end();
                let _ = child.kill().await;
                (-1, true, false)
            }
        };
        // It stays among the running ones until its output ends: what the shell left behind may hold
        // that open, and can still be stopped.
        tree.exited.store(true, Ordering::SeqCst);
        // One deadline for both, so a program holding both open is waited for once.
        let stopped = timed_out || by_signal || killed.load(Ordering::SeqCst);
        let deadline = tokio::time::Instant::now() + if stopped { Duration::from_secs(2) } else { LEFT_OPEN_GRACE };
        let (out, t1, open1) = reader_output(stdout, &stdout_out, deadline).await;
        let (err, t2, open2) = reader_output(stderr, &stderr_out, deadline).await;
        // A stop can also come during that wait.
        let left_open = (open1 || open2) && !stopped && !killed.load(Ordering::SeqCst);
        entry.finished = true;
        drop(entry);
        let (stdout, stderr) = (String::from_utf8_lossy(&out).into_owned(), String::from_utf8_lossy(&err).into_owned());
        let (stdout, stderr) = if cfg!(windows) { (unwrap_native_errors(&stdout), unwrap_native_errors(&stderr)) } else { (stdout, stderr) };
        Ok(ExecResult {
            stdout,
            stderr,
            exit_code,
            timed_out,
            truncated: t1 || t2,
            left_open,
        })
    }

    /// What a running command has written lately; None once it has ended.
    pub fn peek(&self, id: &str) -> Option<Peek> {
        let running = self.running.lock().unwrap();
        let run = running.get(id)?;
        let ((stdout, out_at), (stderr, err_at)) = (run.stdout.latest(), run.stderr.latest());
        let last = out_at.max(err_at).unwrap_or(run.started);
        Some(Peek { stdout, stderr: unwrap_native_errors(&stderr), quiet_ms: last.elapsed().as_millis() as u64 })
    }

    pub fn kill(&self, id: &str) -> bool {
        let tree = {
            let running = self.running.lock().unwrap();
            let Some(run) = running.get(id) else { return false };
            // Before anything ends, so `run` can't see the command gone and the flag still unset.
            run.killed.store(true, Ordering::SeqCst);
            Arc::clone(&run.tree)
        };
        tree.end()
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
        // wait gives up at its deadline and still reports the bytes it had by then.
        let (mut writer, reader) = tokio::io::duplex(64);
        let output = Arc::new(Output::default());
        let task = tokio::spawn(read_capped(reader, Arc::clone(&output)));
        tokio::io::AsyncWriteExt::write_all(&mut writer, b"partial").await.unwrap();
        let deadline = tokio::time::Instant::now() + Duration::from_millis(200);
        let (bytes, truncated, open) = reader_output(task, &output, deadline).await;
        assert!(open);
        assert_eq!(String::from_utf8_lossy(&bytes), "partial");
        assert!(!truncated);
        drop(writer);
    }

    #[tokio::test]
    async fn the_latest_output_shows_while_a_command_runs() {
        let output = Output::default();
        output.push(&vec![b'a'; MAX_OUTPUT]);
        output.push(b"the end");
        let (tail, at) = output.latest();
        assert_eq!(tail.len(), TAIL);
        assert!(tail.ends_with("athe end") && at.is_some());

        let p = Arc::new(Processes::default());
        let command = if cfg!(windows) { "Write-Output working; Start-Sleep -Seconds 30" } else { "echo working; sleep 30" };
        let req = ExecRequest { id: "peek".into(), command: command.into(), cwd: String::new(), timeout_ms: 60_000, env: HashMap::new() };
        let running = {
            let p = Arc::clone(&p);
            tokio::spawn(async move { p.run(req, &std::env::temp_dir()).await.unwrap() })
        };
        let deadline = Instant::now() + Duration::from_secs(20);
        let peek = loop {
            match p.peek("peek") {
                Some(peek) if !peek.stdout.is_empty() => break peek,
                _ => assert!(Instant::now() < deadline, "it never showed any output"),
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        };
        assert_eq!(peek.stdout.trim(), "working");
        assert!(peek.quiet_ms < 5_000);
        assert!(p.kill("peek"));
        // Looking took nothing from the result.
        assert_eq!(running.await.unwrap().stdout.trim(), "working");
        assert!(p.peek("peek").is_none());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn get_content_reads_utf8_and_still_honours_marks_and_choices() {
        let file = std::env::temp_dir().join(format!("clanker-exec-utf8-{}", std::process::id()));
        let at = file.display();
        std::fs::write(&file, "café · —").unwrap();
        // As it is, rewritten as UTF-16 by a redirect, and as bytes.
        let command = format!("Get-Content '{at}'; (Get-Content -Encoding Byte '{at}').Count; $t = gc -Raw '{at}'; $t > '{at}'; Get-Content '{at}'");
        let r = Processes::default().run(request("utf8", command), &std::env::temp_dir()).await.unwrap();
        let _ = std::fs::remove_file(&file);
        assert_eq!(r.stdout.lines().collect::<Vec<_>>(), ["café · —", "12", "café · —"], "{}", r.stderr);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn stderr_in_a_pipe_is_not_a_failure_but_failures_still_are() {
        let noisy = r#"cmd /c "echo note 1>&2 & exit 0" 2>&1 | Select-Object -Last 3"#;
        for (command, code) in [
            (noisy.to_string(), 0),
            (noisy.replace("exit 0", "exit 3"), 1),
            (format!("{noisy}; Get-Item C:\\no-such-clanker-file"), 1),
            ("cmd /c exit 3".to_string(), 1),
            ("exit 7".to_string(), 7),
            ("cmd /c exit 0 # done".to_string(), 0),
        ] {
            let r = Processes::default().run(request("exit", command.clone()), &std::env::temp_dir()).await.unwrap();
            assert_eq!(r.exit_code, code, "{command}: {}", r.stderr);
        }
        // Output PowerShell lays out at the very end is still printed.
        let r = Processes::default().run(request("table", "Get-ChildItem C:\\ | Select-Object -First 1 Name, Length".into()), &std::env::temp_dir()).await.unwrap();
        assert!(r.stdout.contains("Name"), "{}", r.stdout);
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

    /// A shell that starts a program which starts another, whose pid is written to `file`. With
    /// `leave`, the shell itself exits at once and leaves them running with its output pipes.
    #[cfg(windows)]
    fn nested(file: &Path, leave: bool) -> String {
        // Escaped, or the outer shell would put its own pid there.
        let inner = format!("Set-Content -Path '{}' -Value `$PID; Start-Sleep -Seconds 60", file.display());
        if leave {
            format!("Start-Process -NoNewWindow powershell.exe -ArgumentList '-NoProfile','-Command',\"{inner}\"")
        } else {
            format!("cmd /c powershell.exe -NoProfile -Command \"{inner}\"")
        }
    }

    #[cfg(windows)]
    async fn pid_in(file: &Path) -> u32 {
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        loop {
            if let Some(pid) = std::fs::read_to_string(file).ok().and_then(|t| t.trim().parse().ok()) {
                let _ = std::fs::remove_file(file);
                return pid;
            }
            assert!(std::time::Instant::now() < deadline, "the nested program never started");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    /// Whether the process goes within three seconds; ends it if not, so a failing test leaves none.
    #[cfg(windows)]
    async fn gone(pid: u32) -> bool {
        use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
        use windows::Win32::System::Threading::{OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE};
        let Ok(process) = (unsafe { OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_TERMINATE, false, pid) }) else {
            return true;
        };
        let mut ended = false;
        for _ in 0..30 {
            ended = unsafe { WaitForSingleObject(process, 0) } == WAIT_OBJECT_0;
            if ended {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        unsafe {
            if !ended {
                let _ = TerminateProcess(process, 1);
            }
            let _ = CloseHandle(process);
        }
        ended
    }

    #[cfg(windows)]
    fn request(id: &str, command: String) -> ExecRequest {
        ExecRequest { id: id.into(), command, cwd: String::new(), timeout_ms: 60_000, env: HashMap::new() }
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn an_abandoned_command_takes_its_children_with_it() {
        // What an aborted request does: the server drops the future that is running the command.
        let p = Arc::new(Processes::default());
        let file = std::env::temp_dir().join(format!("clanker-exec-dropped-{}", std::process::id()));
        let req = request("drop", nested(&file, false));
        let running = {
            let p = Arc::clone(&p);
            tokio::spawn(async move { p.run(req, &std::env::temp_dir()).await })
        };
        let pid = pid_in(&file).await;
        running.abort();
        let _ = running.await;
        assert!(gone(pid).await, "a child outlived its abandoned command");
        assert!(p.running.lock().unwrap().is_empty());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn stopping_reaches_children_whose_shell_has_exited() {
        let p = Arc::new(Processes::default());
        let file = std::env::temp_dir().join(format!("clanker-exec-left-{}", std::process::id()));
        let req = request("left", nested(&file, true));
        let running = {
            let p = Arc::clone(&p);
            tokio::spawn(async move { p.run(req, &std::env::temp_dir()).await.unwrap() })
        };
        let pid = pid_in(&file).await;
        // Time for the shell itself to exit, but within LEFT_OPEN_GRACE.
        tokio::time::sleep(Duration::from_secs(1)).await;
        let stopped = p.kill("left");
        assert!(gone(pid).await, "a child outlived the stop");
        assert!(stopped);
        tokio::time::timeout(Duration::from_secs(5), running).await.expect("a stopped command never returned").unwrap();
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_program_holding_the_output_does_not_hold_the_command() {
        let p = Processes::default();
        let file = std::env::temp_dir().join(format!("clanker-exec-holding-{}", std::process::id()));
        // It keeps the command's output for a minute, which used to be how long this took.
        let command = format!("Write-Output before; {}", nested(&file, true));
        let dir = std::env::temp_dir();
        let run = p.run(request("holding", command), &dir);
        let r = tokio::time::timeout(Duration::from_secs(20), run).await.expect("it waited for the program").unwrap();
        assert_eq!((r.stdout.trim(), r.exit_code, r.timed_out, r.left_open), ("before", 0, false, true));
        let pid = pid_in(&file).await;
        // Ends it too.
        assert!(!gone(pid).await, "it went with the command");
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_program_left_open_outlives_a_command_that_finished() {
        let p = Processes::default();
        let file = std::env::temp_dir().join(format!("clanker-exec-open-{}", std::process::id()));
        // A window of its own, so it doesn't hold the command's output.
        let command = nested(&file, true).replace("-NoNewWindow", "-WindowStyle Hidden");
        let r = p.run(request("open", command), &std::env::temp_dir()).await.unwrap();
        assert_eq!(r.exit_code, 0);
        assert!(!p.kill("open"));
        let pid = pid_in(&file).await;
        // Ends it too.
        assert!(!gone(pid).await, "it went with the command");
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
