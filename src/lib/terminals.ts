import { isWebClient, localFetch, localJson } from '@/platform/desktop';
import { uid } from './storage';

/**
 * The desktop host's interactive terminals (desktop/host/src/terminal.rs): a shell in a
 * pseudo-console that outlives the view showing it, so a view can come back to it with its history.
 */

export type ShellInfo = { id: string; name: string; available: boolean };
export type TerminalSession = { id: string; owner?: string; shell: string; cwd: string; exited?: boolean };

const OWNER_KEY = 'clanker-terminal-owner';

/**
 * Whose terminals this page opens: the desktop window's (an empty name) or this browser's, when it
 * shows the web version. Each tidies up only its own (see the workbench's useCleanup).
 */
export function terminalOwner() {
  if (!isWebClient()) return '';
  let owner = localStorage.getItem(OWNER_KEY);
  if (!owner) localStorage.setItem(OWNER_KEY, (owner = `web-${uid()}`));
  return owner;
}

let shells: Promise<ShellInfo[]> | null = null;

/** The shells this computer has, in menu order (fetched once). */
export function terminalShells() {
  shells ??= localJson<{ shells: ShellInfo[] }>('/local/term/shells', undefined, 'GET')
    .then((r) => r.shells)
    .catch((e) => {
      shells = null;
      throw e;
    });
  return shells;
}

export const shellName = (id: string | undefined) =>
  ({ powershell: 'PowerShell', cmd: 'Command Prompt', bash: 'Bash', zsh: 'zsh', sh: 'sh' })[id ?? ''] ?? 'Terminal';

/**
 * Starts a shell. `remember` is the chat or project it belongs to: the host starts it in the folder
 * that one's terminals were last working in (falling back to `cwd`) and remembers where it moves to.
 * The reply says which folder it ended up in.
 */
export async function openTerminal(shell: string, cwd: string, cols: number, rows: number, remember?: string) {
  return localJson<TerminalSession>('/local/term/open', { shell, cwd, cols, rows, owner: terminalOwner(), remember: remember ?? '' });
}

export async function terminalSessions() {
  return (await localJson<{ terminals: TerminalSession[] }>('/local/term/list', undefined, 'GET')).terminals;
}

/**
 * The terminal's output from the start, then as it comes, until it exits or `signal` aborts.
 * `replay` marks the history, sent first: what it had written before this attached.
 */
export async function streamTerminal(id: string, onData: (bytes: Uint8Array, replay: boolean) => void, signal: AbortSignal) {
  const res = await localFetch(`/local/term/${id}/stream`, { signal });
  const reader = res.body?.getReader();
  if (!reader) throw new Error('The terminal sent nothing back.');
  // A host from before it said so counts nothing as history.
  let history = Number(res.headers.get('x-clanker-replay')) || 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    if (!value?.length) continue;
    if (history > 0) {
      const old = value.subarray(0, Math.min(history, value.length));
      history -= old.length;
      onData(old, true);
      if (old.length < value.length) onData(value.subarray(old.length), false);
    } else onData(value, false);
  }
}

/** Sends keystrokes, one request after another so they arrive in order. */
export function terminalInput(id: string) {
  let chain = Promise.resolve();
  return (data: string) => {
    chain = chain
      .then(() => localFetch(`/local/term/${id}/input`, { method: 'POST', body: new TextEncoder().encode(data) }))
      .then(
        () => {},
        () => {}
      );
  };
}

export function resizeTerminal(id: string, cols: number, rows: number) {
  return localJson(`/local/term/${id}/resize`, { cols, rows }).catch(() => {});
}

/**
 * Where the shell is working now: `cd` moves it, and the tab is named after it. Asking is also what
 * keeps it as the folder this chat or project's next terminal starts in.
 */
export async function terminalCwd(id: string) {
  return (await localJson<{ cwd: string }>(`/local/term/${id}/cwd`, undefined, 'GET')).cwd;
}

export function closeTerminal(id: string) {
  return localJson(`/local/term/${id}/close`, {}).catch(() => {});
}

/** The first shell the computer has, for a terminal opened without choosing (PowerShell on Windows). */
export async function defaultShell() {
  const shells = await terminalShells().catch(() => [] as ShellInfo[]);
  return shells.find((s) => s.available)?.id ?? 'powershell';
}
