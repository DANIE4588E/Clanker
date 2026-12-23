import { Directory, File, Paths } from 'expo-file-system';
import { CryptoDigestAlgorithm, digest } from 'expo-crypto';
import { attachmentUri } from '@/lib/attachments';
import { sha256Hex, toHex } from '@/lib/remote/signing';
import { base64EncodeBytes } from '@/lib/subscriptions/pkce';
import { Workspace, workspaceFilesChanged } from '@/lib/workspace';
import { desktopConfig, localFetch } from '@/platform/desktop';
import { useChats } from '@/store/chats';
import { useProjects } from '@/store/projects';
import { sha256HexText } from './hashing';
import { selfName } from './host';
import { projectHost, staysHere } from './owner';
import { keptName, planFiles, type FileEntry, type Listing } from './plan';

/**
 * Files between paired devices: attachments, and the workspaces Clanker keeps for chats and projects
 * (never a folder the user picked). Workspaces are compared by each file's hash, and a file goes
 * over in pieces, picking up where it left off when the connection drops.
 *
 * A place is a workspace's key, or "attachments".
 */
const CHUNK = 512 * 1024;
const MAX_FILE = 100 * 1024 * 1024;
export const ATTACHMENTS = 'attachments';

/** What programs fetch or build for themselves; each device makes its own. */
const MADE = /(^|\/)(node_modules|\.git|\.venv|venv|__pycache__|\.cache|\.skills)(\/|$)/;

export type Call = <T>(method: string, body: unknown) => Promise<T>;

/** Whether a workspace's files sync: one Clanker keeps, for a chat or project that syncs. */
export function syncsPlace(place: string): boolean {
  if (place === 'shared') return true;
  const [, kind, id] = /^(chat|project):([\w-]+)$/.exec(place) ?? [];
  if (kind === 'project') {
    const p = useProjects.getState().projects[id];
    return !!p && !projectHost(p) && !new Workspace(place).external;
  }
  const c = kind === 'chat' ? useChats.getState().conversations[id] : undefined;
  return !!c && !staysHere(c);
}

function fileAt(place: string, path: string): File {
  if (place !== ATTACHMENTS && !syncsPlace(place)) throw new Error('Those files don’t sync.');
  if (place !== ATTACHMENTS) return new Workspace(place).fileAt(path);
  if (!/^[\w.-]+$/.test(path)) throw new Error(`Bad attachment name: ${path}`);
  return new File(attachmentUri(path));
}

// ---- What's there ----------------------------------------------------------------------------

/** Hashes by file, good for as long as the file has the same size and time. In memory: they're quick to make again. */
const hashes = new Map<string, { at: string; hash: string }>();

const checksum = async (file: File) => toHex(new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, await file.bytes())));

async function hashOf(file: File, at: string, fresh = false) {
  const known = hashes.get(file.uri);
  if (!fresh && known?.at === at) return known.hash;
  const hash = await checksum(file);
  hashes.set(file.uri, { at, hash });
  return hash;
}

const walk = async (place: string) => (await new Workspace(place).walkAsync()).filter((f) => !MADE.test(f.path));

/** Changes when a workspace's files do. Empty for one with no files. */
export async function signature(place: string): Promise<string> {
  const all = await walk(place);
  if (!all.length) return '';
  const listing = all.map((f) => `${f.path}\n${f.size}\n${Math.round(f.modified)}`).sort().join('\n');
  return (await sha256HexText(listing)).slice(0, 16);
}

type Checking = (checked: number, count: number) => void;

export async function listing(place: string, fresh = false, checking?: Checking): Promise<Listing> {
  if (!syncsPlace(place)) throw new Error('Those files don’t sync.');
  const ws = new Workspace(place);
  const files: FileEntry[] = [];
  const skipped: string[] = [];
  const entries = await walk(place);
  let start = Date.now();
  let reported = start;
  for (const f of entries) {
    if (Date.now() - start >= 6) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      start = Date.now();
      if (start - reported >= 250) {
        checking?.(files.length + skipped.length, entries.length);
        reported = start;
      }
    }
    if (f.size > MAX_FILE) skipped.push(f.path);
    else files.push({ path: f.path, size: f.size, mtime: f.modified, hash: await hashOf(ws.fileAt(f.path), `${f.size}:${f.modified}`, fresh) });
  }
  return { now: Date.now(), files, skipped };
}

// ---- Pieces ----------------------------------------------------------------------------------

/**
 * Base64 for a piece of a file. The engines' own base64 is native code, so a 512 KB chunk costs a
 * fraction of what the character-at-a-time encoder does — file transfers otherwise stall the app at
 * every chunk. Its output is the same standard base64 with padding.
 */
const B64_SLICE = 3 * 2730; // a multiple of 3, so only the last slice carries the padding

export function toBase64(bytes: Uint8Array): string {
  if (typeof globalThis.btoa !== 'function') return base64EncodeBytes(bytes);
  let out = '';
  for (let at = 0; at < bytes.length; at += B64_SLICE) {
    const piece = bytes.subarray(at, at + B64_SLICE);
    let binary = '';
    for (let i = 0; i < piece.length; i += 512) binary += String.fromCharCode(...piece.subarray(i, i + 512));
    out += btoa(binary);
  }
  return out;
}

export async function readPiece(file: File, offset: number): Promise<Uint8Array> {
  if (desktopConfig()) {
    if (offset >= file.size) return new Uint8Array();
    const res = await localFetch(`/local/fs/read?path=${encodeURIComponent(file.uri)}`, { headers: { Range: `bytes=${offset}-${offset + CHUNK - 1}` } });
    return new Uint8Array(await res.arrayBuffer());
  }
  const handle = file.open();
  try {
    handle.offset = offset;
    return await handle.readBytes(CHUNK);
  } finally {
    handle.close();
  }
}

/** Where a file being received collects, until it's whole. `version` tells it from an older one of that name. */
function partOf(place: string, path: string, version: string) {
  const dir = new Directory(Paths.cache, 'sync');
  if (!dir.exists) dir.create({ intermediates: true });
  return new File(dir, sha256Hex(`${place}\n${path}\n${version}`).slice(0, 32));
}

/** Recheck the actual destination, including edits with the same size and timestamp. */
async function guard(file: File, expected?: string | null) {
  if (expected === undefined) return;
  const stamp = file.modificationTime;
  if ((file.exists ? await checksum(file) : null) !== expected || file.modificationTime !== stamp) {
    throw new Error('The destination changed during sync.');
  }
}

async function settle(part: File, place: string, path: string, version: string, size: number, expected?: string | null) {
  if (part.size !== size || (version && await checksum(part) !== version)) {
    part.delete();
    throw new Error('File contents changed during sync.');
  }
  const target = fileAt(place, path);
  if (place === ATTACHMENTS) {
    const dir = new Directory(Paths.document, 'attachments');
    if (!dir.exists) dir.create({ intermediates: true });
  } else new Workspace(place).ensureParent(path);
  try {
    await guard(target, expected);
    part.moveSync(target, { overwrite: expected !== null });
  } catch (error) {
    // A completed part with an outdated destination must not be resumed at EOF.
    if (part.exists && part.uri !== target.uri) part.delete();
    hashes.delete(target.uri);
    throw error;
  }
  if (version) hashes.set(target.uri, { at: `${target.size}:${target.modificationTime}`, hash: version });
  else hashes.delete(target.uri);
}

/** Brings a file here, under another name with `as`. False when it's no longer there. */
export async function pullFile(call: Call, place: string, path: string, version = '', as = path, expected?: string | null): Promise<boolean> {
  const part = partOf(place, path, version);
  for (;;) {
    const offset = part.exists ? part.size : 0;
    const r = await call<{ base64: string; size: number; hash?: string } | null>('files.get', { place, path, offset });
    if (!r) return false;
    if (r.base64) part.writeSync(r.base64, { encoding: 'base64', append: offset > 0 });
    else if (!part.exists) part.writeSync('');
    if (part.size >= r.size) {
      await settle(part, place, as, version || r.hash || '', r.size, expected);
      return true;
    }
    if (!r.base64) throw new Error(`${path} changed while it was being sent.`);
  }
}

export async function pushFile(call: Call, place: string, path: string, version = '', as = path, expected?: string | null): Promise<void> {
  const file = fileAt(place, path);
  const { size } = file;
  if (!version && place === ATTACHMENTS) version = await checksum(file);
  let { have } = await call<{ have: number }>('files.have', { place, path: as, version });
  for (;;) {
    const piece = await readPiece(file, have);
    const r = await call<{ have: number }>('files.put', { place, path: as, version, expected, offset: have, size, base64: toBase64(piece) });
    if (r.have >= size) return;
    if (r.have === have && !piece.length) throw new Error(`${path} changed while it was being sent.`);
    have = r.have;
  }
}

// ---- A whole workspace -----------------------------------------------------------------------

/**
 * Brings a workspace in step with the other device's. `base` is each file's hash when they last
 * were; the returned one is for next time. A file that can't be moved (a name the other system
 * doesn't allow) is left for later rather than holding up the rest.
 */
export async function syncWorkspace(request: Call, place: string, base: Record<string, string>, otherName: string, onError: (error: unknown) => void, fresh = false, checking?: Checking) {
  const [here, there] = [await listing(place, fresh, checking), await request<Listing>('files.list', { place, fresh })];
  const steps = planFiles(here, there, base);
  const total = steps.filter((step) => step.do !== 'same').length;
  let remaining = total;
  const call: Call = (method, body) => request(method, { ...(body as object), remaining, total });
  const l = new Map(here.files.map((f) => [f.path, f]));
  const r = new Map(there.files.map((f) => [f.path, f]));
  const taken = (path: string) => l.has(path) || r.has(path);
  const next: Record<string, string> = {};
  let changed = false;
  async function receive(path: string, hash: string, as = path) {
    if (!(await pullFile(call, place, path, hash, as, l.get(as)?.hash ?? null))) throw new Error(`${path} disappeared during sync.`);
    changed = true;
  }
  for (const step of steps) {
    const { path } = step;
    try {
      const mine = l.get(path)?.hash;
      const theirs = r.get(path)?.hash;
      if (step.do === 'same') next[path] = mine!;
      else if (step.do === 'deleteHere') {
        const file = fileAt(place, path);
        await guard(file, mine);
        file.delete();
        changed = true;
      } else if (step.do === 'deleteThere') await call('files.delete', { place, path, expected: theirs });
      else if (step.do === 'push') {
        await pushFile(call, place, path, mine, path, theirs ?? null);
        next[path] = mine!;
      } else if (step.do === 'pull') {
        await receive(path, theirs!);
        next[path] = theirs!;
      } else if (step.do === 'both' && step.newer === 'here') {
        const kept = keptName(path, otherName, taken);
        await receive(path, theirs!, kept);
        await pushFile(call, place, kept, theirs, kept, null);
        await pushFile(call, place, path, mine, path, theirs ?? null);
        next[path] = mine!;
        next[kept] = theirs!;
      } else {
        const kept = keptName(path, selfName(), taken);
        await pushFile(call, place, path, mine, kept, null);
        await guard(fileAt(place, path), mine);
        fileAt(place, path).copySync(fileAt(place, kept), { overwrite: false });
        await receive(path, theirs!);
        next[path] = theirs!;
        next[kept] = mine!;
      }
    } catch (e) {
      onError(e);
      if (base[path]) next[path] = base[path];
    } finally {
      if (step.do !== 'same') remaining--;
    }
  }
  if (changed) workspaceFilesChanged();
  return { next, skipped: [...new Set([...here.skipped, ...there.skipped])] };
}

// ---- Answering -------------------------------------------------------------------------------

export const fileHandlers = {
  'files.list': ({ place, fresh }: { place: string; fresh?: boolean }, checking?: Checking) => listing(place, fresh, checking),
  'files.get': async ({ place, path, offset }: { place: string; path: string; offset: number }) => {
    const file = fileAt(place, path);
    if (!file.exists) return null;
    const base64 = toBase64(await readPiece(file, offset));
    const hash = place === ATTACHMENTS ? await hashOf(file, `${file.size}:${file.modificationTime}`) : undefined;
    return { base64, size: file.size, hash };
  },
  'files.have': ({ place, path, version }: { place: string; path: string; version: string }) => {
    fileAt(place, path);
    const part = partOf(place, path, version);
    return { have: part.exists ? part.size : 0 };
  },
  'files.put': async ({ place, path, version, offset, size, base64, expected }: { expected?: string | null; place: string; path: string; version: string; offset: number; size: number; base64: string }) => {
    fileAt(place, path);
    const part = partOf(place, path, version);
    const have = part.exists ? part.size : 0;
    if (have !== offset) return { have };
    if (base64 || !part.exists) part.writeSync(base64, { encoding: 'base64', append: offset > 0 });
    const now = part.size;
    if (now >= size) {
      await settle(part, place, path, version, size, expected);
      workspaceFilesChanged();
    }
    return { have: now };
  },
  'files.delete': async ({ place, path, expected }: { place: string; path: string; expected?: string }) => {
    const file = fileAt(place, path);
    if (place !== ATTACHMENTS && file.exists) {
      await guard(file, expected);
      file.delete();
    }
    workspaceFilesChanged();
    return {};
  },
};
