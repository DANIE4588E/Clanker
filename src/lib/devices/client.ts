import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import { fetch } from '@/lib/net';
import { bridgeTime, clockOffset, EMPTY_SHA256, setClockOffset, sha256Hex, signRequest, UNSIGNED_PAYLOAD, verifyResponseSignature } from '@/lib/remote/signing';
import { desktopConfig, localExec, localFetch } from '@/platform/desktop';
import { devicesReady, useDevices, type DeviceFolder, type DevicePermission, type PairedDevice } from '@/store/devices';
import { foundUrls, isTunnel } from './host';
import { isSealed, openReply, sealRequest } from './seal';
import { noHold } from './timers';

/**
 * Talking to a device: the signed device API of a paired one (desktop/host on a computer,
 * modules/clanker-host on a phone), or, in the desktop app, the local API of the computer it runs on.
 * Both answer the same file and shell operations, so the agent's device tools don't care which.
 */

export type DeviceStat = { exists: boolean; dir: boolean; size: number; mtime: number; ctime: number };
export type DeviceEntry = { name: string; dir: boolean; size: number; mtime: number };
export type SearchMatch = { path: string; line: number; text: string };
export type SearchResult = { matches: SearchMatch[]; total: number; files: number };
export type GlobResult = { entries: { path: string; size: number; mtime: number }[]; truncated: boolean };
export type ExecResult = { stdout: string; stderr: string; exitCode: number; timedOut: boolean; truncated: boolean; leftOpen?: boolean };
export type DeviceInfo = {
  deviceId: string;
  name: string;
  os: string;
  shell: string;
  folders: DeviceFolder[];
  permission: DevicePermission;
  appOpen: boolean;
};

export class DeviceError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly code?: string
  ) {
    super(message);
  }
}

export interface DeviceClient {
  /** The device's name, for messages. */
  readonly name: string;
  readonly local: boolean;
  stat(path: string, signal?: AbortSignal): Promise<DeviceStat>;
  list(path: string, signal?: AbortSignal): Promise<DeviceEntry[]>;
  read(path: string, signal?: AbortSignal): Promise<Uint8Array>;
  write(path: string, data: Uint8Array | Blob, signal?: AbortSignal): Promise<void>;
  mkdir(path: string): Promise<void>;
  remove(path: string): Promise<void>;
  relocate(op: 'copy' | 'move', from: string, to: string, overwrite: boolean): Promise<string>;
  search(req: { path: string; pattern: string; glob?: string; ignoreCase?: boolean; maxResults?: number }, signal?: AbortSignal): Promise<SearchResult>;
  glob(req: { path: string; pattern?: string; limit?: number }, signal?: AbortSignal): Promise<GlobResult>;
  resolve(path: string): Promise<string>;
  exec(req: { id: string; command: string; cwd?: string; timeoutMs: number }, signal?: AbortSignal): Promise<ExecResult>;
  kill(id: string): Promise<void>;
}

async function failure(res: Response) {
  const text = await res.text();
  let message = text;
  try {
    message = JSON.parse(text).error ?? text;
  } catch {}
  return new DeviceError(message.slice(0, 600) || `HTTP ${res.status}`, res.status, res.headers.get('x-clanker-error') ?? undefined);
}

// ---- A paired device ------------------------------------------------------------------------

/** The address that last answered, per device. In memory only. */
const working = new Map<string, string>();

/** How many addresses are kept for a device. */
export const MAX_URLS = 12;

const PROBE_MS = 4000;
/** For an address not known to work: over a VPN, the first packets can take a while to find their way. */
const FIRST_PROBE_MS = 8000;
/** Finding a device from any network can take longer: it's looked up first, then connected to. */
const FIND_MS = 20_000;

/**
 * A request to the app there can take as long as it needs, but not once the connection is gone:
 * switching networks leaves one that never answers and never fails. So while one waits, the device
 * is asked whether it's still there; its listener answers that even while the app is busy.
 */
const WATCH_MS = 8000;
/** The listeners give up on the app after two minutes. Past that nothing comes, plus time to send the body. */
const LIMIT_MS = 130_000;
const SLOWEST_BYTES_PER_MS = 30;

/** Hashing in JS is fine for a small request; a big one (chats, files) would hold up the app. */
const hashOf = async (body: string) =>
  body.length < 4096 ? sha256Hex(body) : (await digestStringAsync(CryptoDigestAlgorithm.SHA256, body)).toLowerCase();

export class RemoteDevice implements DeviceClient {
  readonly local = false;

  constructor(readonly device: PairedDevice) {}

  get name() {
    return this.device.name;
  }

  private async token() {
    if (this.device.token) return this.device.token;
    await devicesReady();
    const token = useDevices.getState().devices.find((d) => d.id === this.device.id)?.token;
    if (!token) throw new DeviceError(`The pairing for ${this.device.name} is missing. Pair it again in Settings → Devices.`);
    return token;
  }

  private sign(token: string, method: string, path: string, hash: string) {
    const signed = signRequest({ token, method, path, bridgeId: this.device.id, bodyHash: hash, timestamp: Date.now() + clockOffset(this.device.id) });
    return { nonce: signed.nonce, headers: { ...signed.headers, 'X-Clanker-Peer': this.device.peerId } };
  }

  /** One signed request to one address, retried once on the host's clock if it refused this one's. */
  private async attempt(url: string, method: string, path: string, body: string | Uint8Array | Blob | undefined, signal?: AbortSignal) {
    const token = await this.token();
    const hash = body === undefined ? EMPTY_SHA256 : typeof body === 'string' ? await hashOf(body) : UNSIGNED_PAYLOAD;
    const send = async () => {
      const { headers } = this.sign(token, method, path, hash);
      return fetch(`${url}${path}`, {
        method,
        signal,
        body: body as BodyInit | undefined,
        headers: { ...headers, ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : body ? { 'Content-Type': 'application/octet-stream' } : {}) },
      });
    };
    let res = await send();
    const hostTime = bridgeTime(res);
    if (hostTime !== undefined && res.headers.get('x-clanker-error') === 'clock') {
      setClockOffset(this.device.id, hostTime - Date.now());
      res = await send();
    }
    return res;
  }

  /** Checks one address quickly: the host there must sign its answer with this device's token. */
  private async probe(url: string, signal?: AbortSignal, ms = PROBE_MS): Promise<DeviceInfo> {
    const token = await this.token();
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort);
    const timer = setTimeout(abort, ms);
    try {
      const path = '/v1/info';
      let nonce = '';
      const send = () => {
        const signed = this.sign(token, 'GET', path, EMPTY_SHA256);
        nonce = signed.nonce;
        return fetch(`${url}${path}`, { method: 'GET', signal: controller.signal, headers: signed.headers });
      };
      let res = await send();
      const hostTime = bridgeTime(res);
      if (hostTime !== undefined && res.headers.get('x-clanker-error') === 'clock') {
        setClockOffset(this.device.id, hostTime - Date.now());
        res = await send();
      }
      if (!res.ok) throw await failure(res);
      const text = await res.text();
      if (!verifyResponseSignature(token, nonce, this.device.id, text, res.headers.get('x-clanker-response-signature') ?? '')) {
        throw new DeviceError(`Something else answered at ${url}, not ${this.device.name}.`);
      }
      return JSON.parse(text) as DeviceInfo;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }

  /** Finds an address that answers, the last good one unless `fresh`, and refreshes what's saved about the device. */
  async info(signal?: AbortSignal, fresh = false): Promise<DeviceInfo> {
    const known = working.get(this.device.id);
    if (known && !fresh) {
      const info = await this.probe(known, signal).catch(() => null);
      if (info) return this.noted(known, info);
    }
    const all = [...new Set([...(this.saved() ?? this.device).urls, ...(await foundUrls(this.device.id))])];
    const errors: unknown[] = [];
    // All at once: an address that's no longer its own takes seconds to say so.
    const found = await new Promise<{ url: string; info: DeviceInfo } | null>((resolve) => {
      let left = all.length;
      if (!left) resolve(null);
      for (const url of all) {
        this.probe(url, signal, isTunnel(url) ? FIND_MS : FIRST_PROBE_MS).then(
          (info) => resolve({ url, info }),
          (e) => {
            errors.push(e);
            if (!--left) resolve(null);
          }
        );
      }
    });
    if (found) return this.noted(found.url, found.info);
    working.delete(this.device.id);
    // It did answer, but said no: it may have unpaired this device.
    const refused = errors.find((e) => e instanceof DeviceError && e.status && e.status !== 404 && e.code !== 'wrong_host');
    if (refused) throw refused;
    throw new DeviceError(`Can't reach ${this.device.name}. Open Clanker there, and check that both are on the same network (or VPN).`, 0, 'unreachable');
  }

  /** Checks an address the device may have, and keeps it if it answers there. */
  async tryAt(url: string) {
    this.noted(url, await this.probe(url, undefined, FIRST_PROBE_MS));
  }

  private saved() {
    return useDevices.getState().devices.find((d) => d.id === this.device.id);
  }

  /** Keeps what a device just said about itself, where it's new. */
  private noted(url: string, info: DeviceInfo) {
    working.set(this.device.id, url);
    const now = this.saved();
    if (!now) return info;
    const next = {
      name: info.name,
      os: info.os,
      shell: info.shell,
      folders: info.folders,
      permission: info.permission,
      urls: now.urls.includes(url) || isTunnel(url) ? now.urls : [url, ...now.urls].slice(0, MAX_URLS),
      askFirst: info.permission === 'read' ? false : now.askFirst,
    };
    const changed = (Object.keys(next) as (keyof typeof next)[]).some((k) => JSON.stringify(next[k]) !== JSON.stringify(now[k]));
    if (changed || Date.now() - (now.lastSeen ?? 0) > 60_000) useDevices.getState().update(this.device.id, { ...next, lastSeen: Date.now() });
    return info;
  }

  private async url(signal?: AbortSignal) {
    const known = working.get(this.device.id);
    if (known) return known;
    await this.info(signal);
    return working.get(this.device.id)!;
  }

  /** A signed request, moving to another address once if the one that last worked stopped answering. */
  async request(method: string, path: string, body?: string | Uint8Array | Blob, signal?: AbortSignal): Promise<Response> {
    const url = await this.url(signal);
    let res: Response;
    try {
      res = await this.attempt(url, method, path, body, signal);
    } catch (e) {
      if (signal?.aborted) throw e;
      working.delete(this.device.id);
      const next = await this.url(signal);
      res = await this.attempt(next, method, path, body, signal);
    }
    if (!res.ok) throw await failure(res);
    return res;
  }

  async json<T>(path: string, body: unknown = {}, signal?: AbortSignal): Promise<T> {
    const res = await this.request('POST', path, JSON.stringify(body), signal);
    return (await res.json()) as T;
  }

  stat(path: string, signal?: AbortSignal) {
    return this.json<DeviceStat>('/v1/fs/stat', { path }, signal);
  }
  async list(path: string, signal?: AbortSignal) {
    return (await this.json<{ entries: DeviceEntry[] }>('/v1/fs/list', { path }, signal)).entries;
  }
  async read(path: string, signal?: AbortSignal) {
    const res = await this.request('GET', `/v1/fs/read?path=${encodeURIComponent(path)}`, undefined, signal);
    return new Uint8Array(await res.arrayBuffer());
  }
  async write(path: string, data: Uint8Array | Blob, signal?: AbortSignal) {
    await this.request('PUT', `/v1/fs/write?path=${encodeURIComponent(path)}`, data, signal);
  }
  async mkdir(path: string) {
    await this.json('/v1/fs/create', { path, intermediates: true, idempotent: true });
  }
  async remove(path: string) {
    await this.json('/v1/fs/delete', { path });
  }
  async relocate(op: 'copy' | 'move', from: string, to: string, overwrite: boolean) {
    return (await this.json<{ path: string }>(`/v1/fs/${op}`, { from, to, overwrite })).path;
  }
  search(req: Parameters<DeviceClient['search']>[0], signal?: AbortSignal) {
    return this.json<SearchResult>('/v1/fs/search', req, signal);
  }
  glob(req: Parameters<DeviceClient['glob']>[0], signal?: AbortSignal) {
    return this.json<GlobResult>('/v1/fs/glob', req, signal);
  }
  async resolve(path: string) {
    return (await this.json<{ path: string }>('/v1/fs/resolve', { path })).path;
  }
  exec(req: Parameters<DeviceClient['exec']>[0], signal?: AbortSignal) {
    return this.json<ExecResult>('/v1/exec', req, signal);
  }
  async kill(id: string) {
    await this.json('/v1/exec/kill', { id }).catch(() => {});
  }

  /** An upload ticket for `path` here, and the URLs it can be used at. */
  ticket(path: string) {
    return this.json<{ ticket: string; urls: string[]; path: string }>('/v1/transfer/ticket', { path });
  }
  /** Has this device send a file of its own straight to another's ticket URLs. */
  push(path: string, urls: string[], signal?: AbortSignal) {
    return this.json<{ bytes: number; url: string }>('/v1/transfer/push', { path, urls }, signal);
  }

  /** Runs a request, and ends it once the device is gone or had all the time it could need. */
  private watched<T>(bytes: number, run: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    return new Promise<T>((resolve, reject) => {
      let over = false;
      let misses = 0;
      let timer: ReturnType<typeof setTimeout>;
      const until = Date.now() + LIMIT_MS + bytes / SLOWEST_BYTES_PER_MS;
      const end = (then: () => void) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancelled);
        then();
      };
      const cancelled = () => {
        abort();
        end(() => reject(new DeviceError('Stopped.')));
      };
      // Not left to the aborted fetch, which may take its time to notice.
      const gone = (why: string) => {
        working.delete(this.device.id);
        abort();
        end(() => reject(new DeviceError(why, 0, 'unreachable')));
      };
      const look = async () => {
        if (Date.now() > until) return gone(`${this.device.name} didn’t answer in time.`);
        const url = working.get(this.device.id);
        // Without one, the request is still looking for an address, which ends by itself.
        const there = !url || (await this.probe(url).then(() => true, (e) => e instanceof DeviceError && !!e.status));
        if (over) return;
        // Twice, as one may just have been lost on the way.
        misses = there ? 0 : misses + 1;
        if (misses > 1) return gone(`Lost the connection to ${this.device.name}.`);
        timer = noHold(setTimeout(look, misses ? 1000 : WATCH_MS));
      };
      timer = noHold(setTimeout(look, WATCH_MS));
      if (signal?.aborted) return cancelled();
      signal?.addEventListener('abort', cancelled);
      run(controller.signal).then(
        (value) => end(() => resolve(value)),
        (e) => end(() => reject(e))
      );
    });
  }

  /** A request for the Clanker app running on the device (sync, chats that run there), encrypted. */
  async app<T>(method: string, body: unknown = {}, signal?: AbortSignal): Promise<T> {
    const token = await this.token();
    const request = await sealRequest(token, method, body);
    const reply = await this.watched(request.sealed.length, (s) => this.json<unknown>(`/v1/app/${method}`, request, s), signal);
    if (!isSealed(reply)) throw new DeviceError(`${this.device.name} has an older version of Clanker. Update it there.`, 426, 'old');
    return openReply<T>(token, method, request, reply);
  }
}

// ---- The computer the desktop app runs on ---------------------------------------------------

/** The desktop app's own computer, through its host's local API: everywhere, without asking. */
export class LocalDevice implements DeviceClient {
  readonly local = true;

  constructor(readonly name: string) {}

  private async json<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    const res = await localFetch(path, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, signal }).catch((e) => {
      throw new DeviceError(e instanceof Error ? e.message : String(e), (e as { status?: number }).status ?? 0);
    });
    return (await res.json()) as T;
  }

  stat(path: string, signal?: AbortSignal) {
    return this.json<DeviceStat>('/local/fs/stat', { path }, signal);
  }
  async list(path: string, signal?: AbortSignal) {
    return (await this.json<{ entries: DeviceEntry[] }>('/local/fs/list', { path }, signal)).entries;
  }
  async read(path: string, signal?: AbortSignal) {
    const res = await localFetch(`/local/fs/read?path=${encodeURIComponent(path)}`, { signal }).catch((e) => {
      throw new DeviceError(e instanceof Error ? e.message : String(e), (e as { status?: number }).status ?? 0);
    });
    return new Uint8Array(await res.arrayBuffer());
  }
  async write(path: string, data: Uint8Array | Blob, signal?: AbortSignal) {
    await localFetch(`/local/fs/write?path=${encodeURIComponent(path)}`, { method: 'PUT', body: data as BodyInit, signal });
  }
  async mkdir(path: string) {
    await this.json('/local/fs/create', { path, intermediates: true, idempotent: true });
  }
  async remove(path: string) {
    await this.json('/local/fs/delete', { path });
  }
  async relocate(op: 'copy' | 'move', from: string, to: string, overwrite: boolean) {
    return (await this.json<{ path: string }>(`/local/fs/${op}`, { from, to, overwrite })).path;
  }
  search(req: Parameters<DeviceClient['search']>[0], signal?: AbortSignal) {
    return this.json<SearchResult>('/local/fs/search', req, signal);
  }
  glob(req: Parameters<DeviceClient['glob']>[0], signal?: AbortSignal) {
    return this.json<GlobResult>('/local/fs/glob', req, signal);
  }
  async resolve(path: string) {
    return (await this.json<{ path: string }>('/local/fs/resolve', { path })).path;
  }
  exec(req: Parameters<DeviceClient['exec']>[0], signal?: AbortSignal) {
    return localExec<ExecResult>(req, signal).catch((e) => {
      throw new DeviceError(e instanceof Error ? e.message : String(e), (e as { status?: number }).status ?? 0);
    });
  }
  async kill(id: string) {
    await this.json('/local/exec/kill', { id }).catch(() => {});
  }
}

/** The desktop's own computer as a device, or null outside the desktop app. */
export function localDevice(): LocalDevice | null {
  const c = desktopConfig();
  return c ? new LocalDevice((c as { name?: string }).name ?? 'This computer') : null;
}
