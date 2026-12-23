import { isWebClient, localJson, localSocket } from '@/platform/desktop';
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

export type TerminalView = {
  /** Its output, as it comes. Call `drawn` once it's on screen: the host holds back a flood until then. */
  onData: (bytes: Uint8Array, replay: boolean, drawn: () => void) => void;
  /** Everything written so far follows, from the start: clear the screen. */
  onReplay: () => void;
  /** Where the shell is working, first and whenever `cd` moves it. */
  onCwd: (cwd: string) => void;
  /** It ended: the shell exited, the host has no such terminal (`gone`), or the connection was lost. */
  onEnd: (why: 'exit' | 'gone' | 'lost') => void;
};

/** Watches a terminal and types into it, over a socket of its own (see the host's `terminal::serve`). */
export function attachTerminal(id: string, view: TerminalView) {
  const socket = localSocket(`/local/term/${id}/socket`);
  const encoder = new TextEncoder();
  let ended = false;
  // What was typed or resized before it was connected.
  let early: (string | Uint8Array<ArrayBuffer>)[] | null = [];
  const post = (message: string | Uint8Array<ArrayBuffer>) => {
    if (early) early.push(message);
    else if (socket.readyState === WebSocket.OPEN) socket.send(message);
  };
  const end = (why: 'exit' | 'gone' | 'lost') => {
    if (ended) return;
    ended = true;
    socket.close();
    view.onEnd(why);
  };
  // Told in batches: a message back for every small piece of output would double the traffic.
  let drawn = 0;
  const DRAWN_BATCH = 128 * 1024;
  let history = 0;
  socket.onopen = () => {
    const waiting = early ?? [];
    early = null;
    waiting.forEach(post);
  };
  socket.onmessage = (e) => {
    if (ended) return;
    if (typeof e.data === 'string') {
      const m = JSON.parse(e.data) as { replay?: number; cwd?: string; exit?: true; gone?: true };
      if (m.replay !== undefined) {
        history = m.replay;
        view.onReplay();
      } else if (m.cwd) view.onCwd(m.cwd);
      else if (m.exit) end('exit');
      else if (m.gone) end('gone');
      return;
    }
    const bytes = new Uint8Array(e.data as ArrayBuffer);
    const replay = history > 0;
    history -= Math.min(history, bytes.length);
    view.onData(bytes, replay, () => {
      drawn += bytes.length;
      if (drawn < DRAWN_BATCH) return;
      post(JSON.stringify({ drawn }));
      drawn = 0;
    });
  };
  socket.onclose = () => end('lost');
  return {
    /** Sends keystrokes. */
    type: (data: string) => post(encoder.encode(data)),
    resize: (cols: number, rows: number) => post(JSON.stringify({ resize: [cols, rows] })),
    /** Stops watching; the shell carries on. */
    detach() {
      ended = true;
      socket.close();
    },
  };
}

export function closeTerminal(id: string) {
  return localJson(`/local/term/${id}/close`, {}).catch(() => {});
}

/** The first shell the computer has, for a terminal opened without choosing (PowerShell on Windows). */
export async function defaultShell() {
  const shells = await terminalShells().catch(() => [] as ShellInfo[]);
  return shells.find((s) => s.available)?.id ?? 'powershell';
}
