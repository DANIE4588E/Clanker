//! Running shell commands: the desktop's `run_shell`, and peers' commands on shared folders.
//! PowerShell on Windows, `sh` elsewhere. Output is capped, commands time out, and a running one
//! can be killed with its whole process tree.

use std::collections::HashMap;
use std::path::Path;
use std::process::Stdio;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::AsyncReadExt;
use tokio::process::Command;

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
    running: Mutex<HashMap<String, u32>>,
}

/// Which shell commands run in, for tool descriptions.
pub fn shell_name() -> &'static str {
    if cfg!(windows) {
        "PowerShell"
    } else {
        "sh"
    }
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
        c
    }
}

async fn read_capped<R: tokio::io::AsyncRead + Unpin>(mut r: R) -> (Vec<u8>, bool) {
    let mut out = Vec::new();
    let mut buf = [0u8; 16 * 1024];
    let mut truncated = false;
    loop {
        match r.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if out.len() < MAX_OUTPUT {
                    let room = MAX_OUTPUT - out.len();
                    out.extend_from_slice(&buf[..n.min(room)]);
                    if n > room {
                        truncated = true;
                    }
                } else {
                    truncated = true;
                }
            }
        }
    }
    (out, truncated)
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
        let _ = std::process::Command::new("kill").args(["-9", &pid.to_string()]).status();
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
        self.running.lock().unwrap().insert(req.id.clone(), pid);
        let stdout = tokio::spawn(read_capped(child.stdout.take().unwrap()));
        let stderr = tokio::spawn(read_capped(child.stderr.take().unwrap()));
        let timeout = Duration::from_millis(req.timeout_ms.clamp(1000, 3 * 60 * 60 * 1000));
        let (exit_code, timed_out) = match tokio::time::timeout(timeout, child.wait()).await {
            Ok(Ok(status)) => (status.code().unwrap_or(-1), false),
            Ok(Err(_)) => (-1, false),
            Err(_) => {
                kill_tree(pid);
                let _ = child.kill().await;
                (-1, true)
            }
        };
        self.running.lock().unwrap().remove(&req.id);
        let (out, t1) = stdout.await.unwrap_or_default();
        let (err, t2) = stderr.await.unwrap_or_default();
        Ok(ExecResult {
            stdout: String::from_utf8_lossy(&out).into_owned(),
            stderr: String::from_utf8_lossy(&err).into_owned(),
            exit_code,
            timed_out,
            truncated: t1 || t2,
        })
    }

    pub fn kill(&self, id: &str) -> bool {
        let pid = self.running.lock().unwrap().remove(id);
        match pid {
            Some(pid) if pid != 0 => {
                kill_tree(pid);
                true
            }
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
