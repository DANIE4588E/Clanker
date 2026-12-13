import { Platform } from 'react-native';

/**
 * The desktop app (Tauri, desktop/app) runs the web build of Clanker and gives it the address of its
 * Rust host (desktop/host): a loopback HTTP server that does what native modules do on a phone.
 * Tauri injects this before any script runs. In a plain browser there is none, unless a developer
 * points the page at a headless host with `?desktop=<port>:<token>`.
 */
export type DesktopConfig = {
  port: number;
  token: string;
  /** Reads files only: for URLs that end up in the page (<img src>), where the full token mustn't. */
  readToken: string;
  dataDir: string;
  cacheDir: string;
  deviceId: string;
  os: string;
  shell: string;
  home: string;
  /** "preview" for the side-by-side test build. */
  variant?: string;
  name?: string;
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

let config: DesktopConfig | null | undefined;

/** The desktop host's details, or null when this isn't the desktop app. */
export function desktopConfig(): DesktopConfig | null {
  if (config === undefined) {
    config = Platform.OS === 'web' ? (globalThis.__CLANKER_DESKTOP__ ?? fromQuery() ?? null) : null;
  }
  return config;
}

/** Whether this is the desktop app. */
export const isDesktop = () => !!desktopConfig();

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
  binary = false
): { status: number; text: string; bytes?: Uint8Array } {
  const c = need();
  const xhr = new XMLHttpRequest();
  xhr.open(method, `http://127.0.0.1:${c.port}${path}`, false);
  xhr.setRequestHeader('X-Clanker-Local', c.token);
  if (typeof body === 'string') xhr.setRequestHeader('Content-Type', 'application/json');
  // A synchronous XHR can't ask for an ArrayBuffer; this charset hands back each byte as a char.
  if (binary) xhr.overrideMimeType('text/plain; charset=x-user-defined');
  xhr.send((body ?? null) as XMLHttpRequestBodyInit | null);
  if (xhr.status < 200 || xhr.status >= 300) throw errorOf(xhr.status, xhr.responseText);
  if (!binary) return { status: xhr.status, text: xhr.responseText };
  const raw = xhr.responseText;
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i) & 0xff;
  return { status: xhr.status, text: '', bytes };
}

export function localJsonSync<T = any>(path: string, body?: unknown): T {
  const r = localSync('POST', path, JSON.stringify(body ?? {}));
  return r.text ? JSON.parse(r.text) : (undefined as T);
}

export async function localFetch(path: string, init: RequestInit = {}) {
  const c = need();
  const res = await fetch(`http://127.0.0.1:${c.port}${path}`, {
    ...init,
    headers: { 'X-Clanker-Local': c.token, ...(init.headers as Record<string, string> | undefined) },
  });
  if (!res.ok) throw errorOf(res.status, await res.text());
  return res;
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
