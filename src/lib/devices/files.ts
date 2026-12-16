import { CryptoDigestAlgorithm, digest } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { attachmentUri } from '@/lib/attachments';
import { sha256Hex, toHex } from '@/lib/remote/signing';
import { base64EncodeBytes } from '@/lib/subscriptions/pkce';
import { Workspace, workspaceFilesChanged } from '@/lib/workspace';
import { desktopConfig, localFetch } from '@/platform/desktop';
import { useChats } from '@/store/chats';
import { useProjects } from '@/store/projects';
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

async function hashOf(file: File, at: string) {
  const known = hashes.get(file.uri);
  if (known?.at === at) return known.hash;
  const hash = toHex(new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, await file.bytes())));
  hashes.set(file.uri, { at, hash });
  return hash;
}

const walk = (place: string) => new Workspace(place).walk().filter((f) => !MADE.test(f.path));

/** Changes when a workspace's files do. Empty for one with no files. */
export function signature(place: string): string {
  const all = walk(place);
  return all.length ? sha256Hex(all.map((f) => `${f.path}\n${f.size}\n${Math.round(f.modified)}`).sort().join('\n')).slice(0, 16) : '';
}

export async function listing(place: string): Promise<Listing> {
  if (!syncsPlace(place)) throw new Error('Those files don’t sync.');
  const ws = new Workspace(place);
  const files: FileEntry[] = [];
  const skipped: string[] = [];
  for (const f of walk(place)) {
    if (f.size > MAX_FILE) skipped.push(f.path);
    else files.push({ path: f.path, size: f.size, mtime: f.modified, hash: await hashOf(ws.fileAt(f.path), `${f.size}:${f.modified}`) });
  }
  return { now: Date.now(), files, skipped };
}

// ---- Pieces ----------------------------------------------------------------------------------

async function readPiece(file: File, offset: number): Promise<Uint8Array> {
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

function settle(part: File, place: string, path: string) {
  const target = fileAt(place, path);
  if (place === ATTACHMENTS) {
    const dir = new Directory(Paths.document, 'attachments');
    if (!dir.exists) dir.create({ intermediates: true });
  } else new Workspace(place).ensureParent(path);
  if (target.exists) target.delete();
  part.moveSync(target);
}

/** Brings a file here, under another name with `as`. False when it's no longer there. */
export async function pullFile(call: Call, place: string, path: string, version = '', as = path): Promise<boolean> {
  const part = partOf(place, path, version);
  for (;;) {
    const offset = part.exists ? part.size : 0;
    const r = await call<{ base64: string; size: number } | null>('files.get', { place, path, offset });
    if (!r) return false;
    if (r.base64) part.writeSync(r.base64, { encoding: 'base64', append: offset > 0 });
    else if (!part.exists) part.writeSync('');
    if (part.size >= r.size) break;
    if (!r.base64) throw new Error(`${path} changed while it was being sent.`);
  }
  settle(part, place, as);
  return true;
}

export async function pushFile(call: Call, place: string, path: string, version = '', as = path): Promise<void> {
  const file = fileAt(place, path);
  const { size } = file;
  let { have } = await call<{ have: number }>('files.have', { place, path: as, version });
  for (;;) {
    const piece = await readPiece(file, have);
    const r = await call<{ have: number }>('files.put', { place, path: as, version, offset: have, size, base64: base64EncodeBytes(piece) });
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
export async function syncWorkspace(call: Call, place: string, base: Record<string, string>, otherName: string): Promise<Record<string, string>> {
  const [here, there] = [await listing(place), await call<Listing>('files.list', { place })];
  const steps = planFiles(here, there, base);
  const l = new Map(here.files.map((f) => [f.path, f]));
  const r = new Map(there.files.map((f) => [f.path, f]));
  const taken = (path: string) => l.has(path) || r.has(path);
  const next: Record<string, string> = {};
  let changed = false;
  for (const step of steps) {
    const { path } = step;
    try {
      const mine = l.get(path)?.hash;
      const theirs = r.get(path)?.hash;
      if (step.do === 'same') next[path] = mine!;
      else if (step.do === 'deleteHere') {
        fileAt(place, path).delete();
        changed = true;
      } else if (step.do === 'deleteThere') await call('files.delete', { place, path });
      else if (step.do === 'push') {
        await pushFile(call, place, path, mine);
        next[path] = mine!;
      } else if (step.do === 'pull') {
        if (await pullFile(call, place, path, theirs)) next[path] = theirs!;
        changed = true;
      } else if (step.do === 'both' && step.newer === 'here') {
        const kept = keptName(path, otherName, taken);
        await pullFile(call, place, path, theirs, kept);
        await pushFile(call, place, kept, theirs);
        await pushFile(call, place, path, mine);
        next[path] = mine!;
        next[kept] = theirs!;
        changed = true;
      } else {
        const kept = keptName(path, selfName(), taken);
        await pushFile(call, place, path, mine, kept);
        fileAt(place, path).copySync(fileAt(place, kept));
        await pullFile(call, place, path, theirs);
        next[path] = theirs!;
        next[kept] = mine!;
        changed = true;
      }
    } catch (e) {
      // Offline is for the whole sync to stop at; anything else is about this file.
      if ((e as { code?: string }).code === 'unreachable') throw e;
      console.warn(`Couldn't sync ${path}:`, e);
      if (base[path]) next[path] = base[path];
    }
  }
  if (changed) workspaceFilesChanged();
  return next;
}

// ---- Answering -------------------------------------------------------------------------------

export const fileHandlers = {
  'files.list': ({ place }: { place: string }) => listing(place),
  'files.get': async ({ place, path, offset }: { place: string; path: string; offset: number }) => {
    const file = fileAt(place, path);
    if (!file.exists) return null;
    return { base64: base64EncodeBytes(await readPiece(file, offset)), size: file.size };
  },
  'files.have': ({ place, path, version }: { place: string; path: string; version: string }) => {
    fileAt(place, path);
    const part = partOf(place, path, version);
    return { have: part.exists ? part.size : 0 };
  },
  'files.put': ({ place, path, version, offset, size, base64 }: { place: string; path: string; version: string; offset: number; size: number; base64: string }) => {
    fileAt(place, path);
    const part = partOf(place, path, version);
    const have = part.exists ? part.size : 0;
    if (have !== offset) return { have };
    if (base64 || !part.exists) part.writeSync(base64, { encoding: 'base64', append: offset > 0 });
    const now = part.size;
    if (now >= size) {
      settle(part, place, path);
      workspaceFilesChanged();
    }
    return { have: now };
  },
  'files.delete': ({ place, path }: { place: string; path: string }) => {
    const file = fileAt(place, path);
    if (place !== ATTACHMENTS && file.exists) file.delete();
    workspaceFilesChanged();
    return {};
  },
};
