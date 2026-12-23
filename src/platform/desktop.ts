import { Platform } from 'react-native';

/**
 * The desktop app (Tauri, desktop/app) runs the web build of Clanker and gives it the address of its
 * Rust host (desktop/host): a loopback HTTP server that does what native modules do on a phone.
 * Tauri injects this before any script runs. In a plain browser there is none, unless a developer
 * points the page at a headless host with `?desktop=<port>:<token>`.
 */
export type DesktopConfig = {
  port: number;
  /** Separate connection pool for blocking file calls. Older hosts have only port. */
  syncPort?: number;
  /**
   * Separate connection pools too, since a web view opens at most six connections per port:
   * computer use, web requests (see ./fetchProxy) and calls to paired devices. Older hosts have only port.
   */
  computerPort?: number;
  proxyPort?: number;
  devicesPort?: number;
  token: string;
  /** Reads files only: for URLs that end up in the page (<img src>), where the full token mustn't. */
  readToken: string;
  dataDir: string;
  cacheDir: string;
  deviceId: string;
  os: string;
  /** The installed app's own version. Only the desktop app's window has it. */
  version?: string;
  shell: string;
  home: string;
  /** "preview" for the side-by-side test build. */
  variant?: string;
  name?: string;
  /** Set on a page of the web version: the desktop app's own page does the work (see ./link). */
  client?: true;
};

declare global {
  var __CLANKER_DESKTOP__: DesktopConfig | undefined;
}

function fromQuery(): DesktopConfig | undefined {
  if (typeof window === 'undefined' || typeof location === 'undefined') return undefined;
  try {
    const param = new URLSearchParams(location.search).get('desktop') ?? sessionStorage.getItem('clanker-desktop') ?? '';
    const [port, token] = param.split(':');
    if (!port || !token) return undefined;
    sessionStorage.setItem('clanker-desktop', param);
    // Synchronous on purpose: everything else needs the paths before it can start.
    const xhr = new XMLHttpRequest();
    xhr.open('GET', `http://127.0.0.1:${port}/local/ping`, false);
    xhr.setRequestHeader('X-Clanker-Local', token);
    xhr.send();
    if (xhr.status !== 200) return undefined;
    const info = JSON.parse(xhr.responseText);
    return { port: Number(port), token, ...info };
  } catch {
    return undefined;
  }
}

const WEB_KEY = 'clanker-web';
const CONNECT_HINT = 'Open Clanker on this computer, then use Settings \u2192 Desktop \u2192 Open web version, or \u201cOpen in browser\u201d on its tray icon.';

/**
 * Covers the page with a message, for when there is no app to show: before anything renders, or
 * with the desktop app gone. Null takes it away. Plain DOM, as it has to work without the app.
 */
export function cover(title: string | null, detail = '') {
  const id = 'clanker-cover';
  document.getElementById(id)?.remove();
  if (title === null) return;
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  const box = document.createElement('div');
  box.id = id;
  box.setAttribute('role', 'alert');
  box.style.cssText =
    'position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;' +
    `gap:8px;padding:24px;text-align:center;font:15px/1.5 system-ui,sans-serif;background:${dark ? '#1b1b1a' : '#fbfaf8'};color:${dark ? '#ecebe8' : '#1f1e1c'}`;
  const heading = document.createElement('div');
  heading.style.cssText = 'font-size:18px;font-weight:600';
  heading.textContent = title;
  const text = document.createElement('div');
  text.style.cssText = 'max-width:420px;opacity:.75';
  text.textContent = detail;
  box.append(heading, text);
  document.body.append(box);
}

let halted: Error | null = null;

/**
 * Shows why the app can't start, tries again on its own with `retry`, and ends the script there.
 * Modules that load after that fail the same way, so the first reason is the one that stays.
 */
export function halt(title: string, detail: string, retry = false): never {
  if (halted) throw halted;
  halted = new Error(`${title}: ${detail}`);
  cover(title, detail);
  if (retry) setTimeout(() => location.reload(), 2500);
  throw halted;
}

/**
 * The web version (desktop/host/src/web.rs): the app in a browser on the same computer. It's let in
 * by a link with a one-time code after `#`, and trades that for a key it keeps, which gets it the
 * host's token at each load. The page says where the host is; the dev server's can't, so there the
 * port from the link is kept as well.
 */
function fromWeb(): DesktopConfig | undefined {
  if (typeof window === 'undefined' || typeof location === 'undefined' || typeof document === 'undefined') return undefined;
  const meta = document.querySelector('meta[name="clanker-host"]')?.getAttribute('content');
  const [, linkPort, code] = /^#clanker-web=(\d+)\.([0-9a-f]+)$/.exec(location.hash) ?? [];
  let saved: { port?: string; key?: string } = {};
  try {
    saved = JSON.parse(localStorage.getItem(WEB_KEY) ?? '{}');
  } catch {}
  const port = meta ?? linkPort ?? saved.port;
  if (!port || (!meta && !code && !saved.key)) return undefined;
  // Out of the address bar and the history: it's used up now.
  if (code) history.replaceState(null, '', location.pathname + location.search);
  if (!code && !saved.key) halt('This browser isn\u2019t connected to Clanker', CONNECT_HINT);

  const xhr = new XMLHttpRequest();
  xhr.open('POST', `http://127.0.0.1:${port}/local/web/session`, false);
  if (saved.key) xhr.setRequestHeader('X-Clanker-Web-Key', saved.key);
  if (code) xhr.setRequestHeader('X-Clanker-Web-Code', code);
  try {
    xhr.send();
  } catch {
    // On the dev server, the port is of a run that's over; without it the page is a plain one again.
    if (!meta) localStorage.removeItem(WEB_KEY);
    halt('Clanker isn\u2019t running', CONNECT_HINT, !!meta);
  }
  if (xhr.status !== 200) {
    localStorage.removeItem(WEB_KEY);
    halt('This browser isn\u2019t connected to Clanker', code ? `That link was used already or ran out. ${CONNECT_HINT}` : CONNECT_HINT);
  }
  const { webKey, ...info } = JSON.parse(xhr.responseText);
  localStorage.setItem(WEB_KEY, JSON.stringify({ port, key: webKey }));
  return { ...info, port: Number(port), client: true };
}

let config: DesktopConfig | null | undefined;

/** The desktop host's details, or null when this isn't the desktop app. */
export function desktopConfig(): DesktopConfig | null {
  if (halted) throw halted;
  if (config === undefined) {
    config = Platform.OS === 'web' ? (globalThis.__CLANKER_DESKTOP__ ?? fromQuery() ?? fromWeb() ?? null) : null;
  }
  return config;
}

/** Whether this is the desktop app, its web version included. */
export const isDesktop = () => !!desktopConfig();

/** Whether this is the web version: a view of the desktop app's page, which does the work (see ./link). */
export const isWebClient = () => !!desktopConfig()?.client;

function need(): DesktopConfig {
  const c = desktopConfig();
  if (!c) throw new Error('This needs the Clanker desktop app.');
  return c;
}

export const localBase = () => `http://127.0.0.1:${need().port}`;

export class LocalError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

function errorOf(status: number, text: string) {
  try {
    return new LocalError(JSON.parse(text).error ?? text, status);
  } catch {
    return new LocalError(text || `HTTP ${status}`, status);
  }
}

/**
 * A synchronous request to the host, for the parts of expo-file-system that are synchronous on a
 * phone (exists, size, list, writeSync, ...). Loopback calls take well under a millisecond.
 */
export function localSync(
  method: string,
  path: string,
  body?: string | Uint8Array | null,
  /** true for a file's bytes, 'text' for its contents read as UTF-8 whatever its type; false for JSON. */
  binary: boolean | 'text' = false
): { status: number; text: string; bytes?: Uint8Array } {
  const c = need();
  const xhr = new XMLHttpRequest();
  const files = path.startsWith('/local/fs/') || path === '/local/files/scope';
  const port = files ? c.syncPort ?? c.port : c.port;
  xhr.open(method, `http://127.0.0.1:${port}${path}`, false);
  xhr.setRequestHeader('X-Clanker-Local', c.token);
  if (typeof body === 'string') xhr.setRequestHeader('Content-Type', 'application/json');
  // A synchronous XHR can't ask for an ArrayBuffer; this charset hands back each byte as a char.
  if (binary) xhr.overrideMimeType(`text/plain; charset=${binary === 'text' ? 'utf-8' : 'x-user-defined'}`);
  xhr.send((body ?? null) as XMLHttpRequestBodyInit | null);
  if (xhr.status < 200 || xhr.status >= 300) throw errorOf(xhr.status, xhr.responseText);
  if (binary !== true) return { status: xhr.status, text: xhr.responseText };
  const raw = xhr.responseText;
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i) & 0xff;
  return { status: xhr.status, text: '', bytes };
}

/** A file of the app's own to write (or with null, delete), numbered: the host ignores one older than this page's last. */
export type FileSave = { uri: string; text: string | null; number: number };

const page = Math.random().toString(36).slice(2);

const saveHeaders = (s: FileSave) => ({
  'X-Clanker-Local': need().token,
  'X-Clanker-Path': encodeURIComponent(s.uri),
  'X-Clanker-Save': `${page}.${s.number}`,
  ...(s.text === null ? { 'X-Clanker-Gone': '1' } : {}),
});
const saveUrl = () => `http://127.0.0.1:${need().syncPort ?? need().port}/local/fs/save`;

export async function saveFile(s: FileSave) {
  const res = await fetch(saveUrl(), { method: 'PUT', body: s.text ?? '', headers: saveHeaders(s) });
  if (!res.ok) throw errorOf(res.status, await res.text());
}

export function saveFileSync(s: FileSave) {
  const xhr = new XMLHttpRequest();
  xhr.open('PUT', saveUrl(), false);
  for (const [name, value] of Object.entries(saveHeaders(s))) xhr.setRequestHeader(name, value);
  xhr.send(s.text ?? '');
  if (xhr.status < 200 || xhr.status >= 300) throw errorOf(xhr.status, xhr.responseText);
}

export function localJsonSync<T = any>(path: string, body?: unknown): T {
  const r = localSync('POST', path, JSON.stringify(body ?? {}));
  return r.text ? JSON.parse(r.text) : (undefined as T);
}

export async function localFetch(path: string, init: RequestInit = {}) {
  const c = need();
  const port = path.startsWith('/local/computer/') ? c.computerPort ?? c.port : c.port;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    ...init,
    headers: { 'X-Clanker-Local': c.token, ...(init.headers as Record<string, string> | undefined) },
  });
  if (!res.ok) throw errorOf(res.status, await res.text());
  return res;
}

/**
 * A WebSocket to the host, for what lasts: a web view opens at most six connections per port for
 * HTTP requests, and a request held open (a terminal, a running command) uses one up until it ends.
 * Sockets don't count toward those.
 */
export function localSocket(path: string) {
  const c = need();
  const socket = new WebSocket(`ws://127.0.0.1:${c.port}${path}?t=${encodeURIComponent(c.token)}`);
  socket.binaryType = 'arraybuffer';
  return socket;
}

/** Runs a command in the host (its /local/exec), for as long as it takes. Aborting ends the command. */
export function localExec<T>(request: { id: string; command: string }, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const socket = localSocket('/local/exec/socket');
    const stop = () => {
      reject(new DOMException('Aborted', 'AbortError'));
      socket.close();
    };
    signal?.addEventListener('abort', stop);
    socket.onopen = () => socket.send(JSON.stringify(request));
    socket.onmessage = (e) => {
      const reply = JSON.parse(e.data as string) as { ok?: T; error?: string; status?: number };
      if (reply.error === undefined) resolve(reply.ok as T);
      else reject(new LocalError(reply.error, reply.status ?? 500));
      socket.close();
    };
    // After a reply, or an abort, these change nothing: it's settled.
    socket.onclose = () => {
      signal?.removeEventListener('abort', stop);
      reject(new LocalError('Lost the connection to the desktop app while the command ran.', 0));
    };
  });
}

export async function localJson<T = any>(path: string, body?: unknown, method = 'POST'): Promise<T> {
  const res = await localFetch(path, {
    method,
    ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}), headers: { 'Content-Type': 'application/json' } }),
  });
  const text = await res.text();
  return text ? JSON.parse(text) : (undefined as T);
}

/**
 * An http URL the web view can load a local file from (an <img>, an iframe), since it can't load
 * file:// URIs. The token goes in the query because those can't send headers.
 */
export function displayUrl(uri: string) {
  const c = desktopConfig();
  if (!c || !/^file:/i.test(uri)) return uri;
  return `http://127.0.0.1:${c.port}/local/fs/read?path=${encodeURIComponent(uri)}&t=${encodeURIComponent(c.readToken)}`;
}

const scopes = new Map<string, string>();

/**
 * An http URL for a file:// page whose relative links (scripts, styles, images) should resolve
 * beside it: served from a host URL scoped to the page's folder, which reaches nothing outside it.
 */
export function folderUrl(uri: string): string | undefined {
  const c = desktopConfig();
  if (!c || !/^file:/i.test(uri)) return undefined;
  const clean = uri.split(/[?#]/)[0];
  const cut = clean.lastIndexOf('/');
  const dir = clean.slice(0, cut + 1);
  try {
    let scope = scopes.get(dir);
    if (!scope) {
      scope = localJsonSync<{ scope: string }>('/local/files/scope', { path: dir }).scope;
      scopes.set(dir, scope);
    }
    return `http://127.0.0.1:${c.port}/local/files/${scope}/${clean.slice(cut + 1)}`;
  } catch {
    return undefined;
  }
}

/** Opens a web link in the browser, or a file in its default app. */
export function openExternal(target: string, reveal = false) {
  return localJson('/local/open', { target, reveal });
}

export type PickedPath = { path: string; uri: string; name: string; size: number };

/** Files copied in the file manager (Explorer), which a paste event in the window doesn't carry. */
export async function copiedFiles(): Promise<PickedPath[]> {
  const r = await localJson<{ paths: PickedPath[] }>('/local/clipboard/files', {});
  return r.paths;
}

/** The system's open/save dialogs. */
export async function pickPaths(options: {
  kind?: 'files' | 'folder' | 'save';
  multiple?: boolean;
  title?: string;
  extensions?: string[];
  defaultName?: string;
}): Promise<PickedPath[]> {
  const r = await localJson<{ paths: PickedPath[] }>('/local/dialog', options);
  return r.paths;
}
