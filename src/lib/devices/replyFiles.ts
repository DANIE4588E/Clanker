import { Directory, File, Paths } from 'expo-file-system';
import { workspaceOf } from '@/lib/projects';
import { sha256Hex } from '@/lib/remote/signing';
import { hostWorkspace, Workspace } from '@/lib/workspace';
import { engineAsync } from '@/platform/link';
import { useChats } from '@/store/chats';
import type { PairedDevice } from '@/store/devices';
import { RemoteDevice } from './client';
import { readPiece, toBase64, type Call } from './files';
import { isOnline } from './reach';
import { runOf } from './runs';

/**
 * Files a reply names, for a chat that runs on another device: the images in it, the files it handed
 * over and the web pages it shows. Files in a folder project, and hidden ones, are never copied here by
 * the sync, so they're asked for when they're shown or opened. The copies are kept per chat in the
 * cache, laid out as in the workspace there (see hostWorkspace), and stand in while that device is away.
 */

const MAX_FILE = 100 * 1024 * 1024;
const MAX_IMAGE = 25 * 1024 * 1024;
/** What a page may bring along of its own: it's fetched by just showing it. */
const MAX_PAGE_FILES = 200;
const MAX_PAGE_BYTES = 20 * 1024 * 1024;
/** Files read for the names of others. */
const MAX_SCAN = 2 * 1024 * 1024;
/** What was just brought (the chat list recycles rows) isn't asked about again this soon. */
const FRESH_MS = 30_000;
/** How many paths are asked about at once. */
const MAX_ASKED = 200;

export type HostFile = { path: string; size: number; modified: number };
type Piece = { path: string; version: string; size: number; base64: string };

const deviceOf = (id: string) => runOf(useChats.getState().conversations[id])?.device;
const callTo = (device: PairedDevice): Call => {
  const client = new RemoteDevice(device);
  return (method, body) => client.app(method, body);
};
const versionOf = (size: number, modified: number | null | undefined) => `${size}-${Math.round(modified ?? 0)}`;
const nameOf = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** One job at a time for the same thing: a page on screen twice is fetched once. */
const busy = new Map<string, Promise<unknown>>();
function once<T>(key: string, job: () => Promise<T>): Promise<T> {
  const now = busy.get(key) as Promise<T> | undefined;
  if (now) return now;
  const next = job().finally(() => busy.delete(key));
  busy.set(key, next);
  return next;
}

let pruned = false;
/** The folder of a chat's copies. The first time, those of chats that are gone are deleted. */
function copiesOf(id: string): Workspace {
  const ws = hostWorkspace(id);
  if (!pruned) {
    pruned = true;
    try {
      const { conversations } = useChats.getState();
      const all = ws.dir.parentDirectory;
      if (all.exists) for (const d of all.list()) if (d instanceof Directory && !conversations[d.name]) d.delete();
    } catch {
      // Only a tidy-up of the cache.
    }
  }
  ws.ensure();
  return ws;
}

/** The copy of a path kept here, if there's one. */
function copyOf(ws: Workspace, path: string): HostFile | null {
  try {
    const file = ws.fileAt(path);
    return file.exists ? { path: ws.normalizePath(path), size: file.size, modified: file.modificationTime ?? 0 } : null;
  } catch {
    // A path of the other computer's own ("C:/..."), which only it can place.
    return null;
  }
}

/** Brings a file's bytes into `part`. 'same' when it's still the version that's `known`, null when it isn't there. */
async function receive(call: Call, id: string, path: string, part: File, known?: string, max = MAX_FILE): Promise<Piece | 'same' | null> {
  for (let offset = 0, first: Piece | undefined; ; offset = part.size) {
    const piece = await call<Piece | null>('reply.file', { id, path, offset, ...(offset ? {} : { known }) });
    if (!piece) return null;
    first ??= piece;
    if (!offset && known && piece.version === known) return 'same';
    if (piece.size > max) throw new Error(`"${nameOf(path)}" is too large to bring here.`);
    if (piece.version !== first.version) throw new Error(`"${nameOf(path)}" changed while it was being sent. Try again.`);
    part.writeSync(piece.base64, { encoding: 'base64', append: offset > 0 });
    if (part.size >= piece.size) return first;
    if (!piece.base64) throw new Error(`"${nameOf(path)}" changed while it was being sent. Try again.`);
  }
}

function partFor(key: string) {
  const dir = new Directory(Paths.cache, 'reply-parts');
  if (!dir.exists) dir.create({ intermediates: true });
  return new File(dir, sha256Hex(key).slice(0, 32));
}

// ---- Files -------------------------------------------------------------------------------------

/** The version each copy is, and where it is among them, by the path it was asked for. */
const copies = new Map<string, { version: string; path: string }>();

/** What's at each path in the chat's workspace on the device it runs on; null for nothing. Goes by the copies here while it's away. */
export const hostFiles = engineAsync('hostFiles', async (id: string, paths: string[]): Promise<(HostFile | null)[]> => {
  const device = deviceOf(id);
  if (!device) return paths.map(() => null);
  if (isOnline(device.id)) {
    try {
      const { files } = await callTo(device)<{ files: (HostFile | null)[] }>('reply.files', { id, paths: paths.slice(0, MAX_ASKED) });
      return paths.map((_, i) => files[i] ?? null);
    } catch {
      // Out of reach after all, or an older version of Clanker.
    }
  }
  const ws = copiesOf(id);
  return paths.map((p) => copyOf(ws, p));
});

/** Brings a file here, and returns its path among the chat's copies (see hostWorkspace). */
export const bringFile = engineAsync('bringFile', (id: string, path: string): Promise<string> => once(`${id}\n${path}`, () => bring(id, path)));

async function bring(id: string, path: string): Promise<string> {
  const device = deviceOf(id);
  if (!device) throw new Error('This chat’s device isn’t paired with this one.');
  const ws = copiesOf(id);
  const key = `${id}\n${path}`;
  const known = copies.get(key);
  const have = known && copyOf(ws, known.path) ? known : undefined;
  const kept = () => have?.path ?? copyOf(ws, path)?.path;
  if (!isOnline(device.id)) {
    const copy = kept();
    if (copy) return copy;
    throw new Error(`${device.name} can’t be reached right now, and "${nameOf(path)}" is there.`);
  }
  const part = partFor(key);
  let got: Piece | 'same' | null;
  try {
    got = await receive(callTo(device), id, path, part, have?.version);
  } catch (e) {
    if (part.exists) part.delete();
    throw e;
  }
  if (got === 'same') return have!.path;
  if (!got) throw new Error(`"${nameOf(path)}" is no longer on ${device.name}.`);
  ws.ensureParent(got.path);
  part.moveSync(ws.fileAt(got.path), { overwrite: true });
  copies.set(key, { version: got.version, path: got.path });
  return got.path;
}

// ---- Web pages ---------------------------------------------------------------------------------

const ASSET = String.raw`[\w@%+~./ -]+\.(?:m?js|css|json|png|jpe?g|gif|webp|avif|svg|ico|bmp|mp3|wav|ogg|m4a|mp4|webm|glb|gltf|bin|wasm|woff2?|ttf|otf|txt|csv)`;
const isPage = (path: string) => /\.html?$/i.test(path);

/** The workspace paths of files a page, stylesheet or script loads. `page` is the page's path: files a script names are found from there. */
export function filesNamedIn(text: string, path: string, page: string): string[] {
  const found = new Set<string>();
  const add = (ref: string, from: string) => {
    let clean = ref.trim().split(/[?#]/)[0];
    // Another site, data in the page itself, or the root of a server there isn't.
    if (!clean || /^[a-z][\w+.-]*:/i.test(clean) || clean.startsWith('/')) return;
    try {
      clean = decodeURIComponent(clean);
    } catch {
      // Not percent-encoded after all.
    }
    const parts = from.split('/').slice(0, -1);
    for (const seg of clean.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg !== '..') parts.push(seg);
      else if (parts.pop() === undefined) return;
    }
    if (parts.length) found.add(parts.join('/'));
  };
  const all = (re: RegExp, from: string) => {
    for (const m of text.matchAll(re)) add(m[1], from);
  };
  const html = isPage(path);
  const css = /\.css$/i.test(path);
  if (html) {
    all(/<(?:script|img|iframe|audio|video|source|embed|track|input)\b[^>]*?\ssrc\s*=\s*["']?([^"'\s>]+)/gi, path);
    all(/<(?:link|image|use)\b[^>]*?\shref\s*=\s*["']?([^"'\s>]+)/gi, path);
    all(/\sposter\s*=\s*["']?([^"'\s>]+)/gi, path);
  }
  if (html || css) {
    all(/url\(\s*["']?([^"')]+)["']?\s*\)/gi, path);
    all(/@import\s+["']([^"']+)["']/gi, path);
  }
  if (!css) {
    all(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g, path);
    all(new RegExp(`["'\`](${ASSET})["'\`]`, 'gi'), page);
  }
  found.delete(path);
  return [...found];
}

const pages = new Map<string, { at: number; path: string }>();

/** Brings a web page here with the scripts, styles, images and so on it names, and returns its path among the chat's copies. */
export const bringPage = engineAsync('bringPage', (id: string, path: string, fresh = false): Promise<string> =>
  once(`page\n${id}\n${path}`, async () => {
    const key = `${id}\n${path}`;
    const last = pages.get(key);
    if (!fresh && last && Date.now() - last.at < FRESH_MS && copyOf(hostWorkspace(id), last.path)) return last.path;
    const main = await bringFile(id, path);
    const device = deviceOf(id);
    if (!device || !isOnline(device.id)) return main;
    const ws = hostWorkspace(id);
    const seen = new Set([main]);
    let bytes = 0;
    let wave = [main];
    while (wave.length && seen.size <= MAX_PAGE_FILES) {
      const named = new Set<string>();
      for (const p of wave) {
        if (!/\.(html?|css|m?js)$/i.test(p)) continue;
        const file = ws.fileAt(p);
        if (!file.exists || file.size > MAX_SCAN) continue;
        for (const ref of filesNamedIn(await file.text(), p, main)) if (!seen.has(ref)) named.add(ref);
      }
      const asked = [...named].slice(0, MAX_PAGE_FILES + 1 - seen.size);
      for (const p of asked) seen.add(p);
      if (!asked.length) break;
      const there = (await hostFiles(id, asked)).filter((f): f is HostFile => {
        if (!f || bytes + f.size > MAX_PAGE_BYTES) return false;
        bytes += f.size;
        return true;
      });
      wave = [];
      const work = async () => {
        for (let f = there.shift(); f; f = there.shift()) {
          const known = copies.get(`${id}\n${f.path}`);
          const same = known?.version === versionOf(f.size, f.modified) && copyOf(ws, f.path);
          // One that doesn't come through is missing from the page, as a broken link would be.
          if (same || (await bringFile(id, f.path).catch(() => null))) wave.push(f.path);
        }
      };
      await Promise.all(Array.from({ length: 4 }, work));
    }
    pages.set(key, { at: Date.now(), path: main });
    return main;
  })
);

// ---- Images ------------------------------------------------------------------------------------

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic|ico)$/i;
const images = new Map<string, { at: number; uri: string }>();

/** Whether a path in a reply is an image that the device the chat runs on can be asked for. */
export const isHostImage = (path: string) => IMAGE.test(path) && !/^(https?|data|file):/i.test(path);

/**
 * An image a reply shows, from the device the chat runs on. Returns where the copy is here, the last
 * one while the device can't be reached, or null without any.
 */
export const fetchHostImage = engineAsync('fetchHostImage', async (id: string, path: string): Promise<string | null> => {
  const device = deviceOf(id);
  if (!device || !isHostImage(path)) return null;
  const key = `${id}\n${path}`;
  const seen = images.get(key);
  if (seen && Date.now() - seen.at < FRESH_MS && new File(seen.uri).exists) return seen.uri;
  return once(`image\n${key}`, () => bringImage(device, id, path));
});

async function bringImage(device: PairedDevice, id: string, path: string): Promise<string | null> {
  const dir = new Directory(copiesOf(id).dir, '.images');
  if (!dir.exists) dir.create({ intermediates: true });
  const ext = IMAGE.exec(path)![0].toLowerCase();
  const prefix = `${sha256Hex(path).slice(0, 32)}-`;
  const kept = () => dir.list().filter((f): f is File => f instanceof File && f.name.startsWith(prefix));
  const last = kept()[0];
  if (!isOnline(device.id)) return last?.uri ?? null;
  const part = partFor(`image\n${id}\n${path}`);
  try {
    const known = last?.name.slice(prefix.length, -ext.length);
    const got = await receive(callTo(device), id, path, part, known, MAX_IMAGE);
    if (!got) return null;
    let uri = last?.uri;
    if (got !== 'same') {
      // The version is in the name, so an image made again isn't shown as it was from the image cache.
      const target = new File(dir, `${prefix}${got.version}${ext}`);
      part.moveSync(target, { overwrite: true });
      uri = new File(dir, target.name).uri;
      for (const f of kept()) if (f.uri !== uri) f.delete();
    }
    images.set(`${id}\n${path}`, { at: Date.now(), uri: uri! });
    return uri!;
  } catch (e) {
    console.warn(`${device.name} didn't send ${path}:`, e);
    if (part.exists) part.delete();
    return last?.uri ?? null;
  }
}

// ---- Answering ---------------------------------------------------------------------------------

/** A file of a chat here by a path from its replies, and never one outside its workspace. */
function named(id: string, path: string): { path: string; file: File } | null {
  const c = useChats.getState().conversations[id];
  if (!c) return null;
  const ws = workspaceOf(c);
  const file = ws.fileAt(path);
  return file.exists ? { path: ws.normalizePath(path), file } : null;
}

/** For devices that may use this one in full (see ./rpc): they can have an agent read these files as well. */
export const replyFileHandlers = {
  'reply.files': ({ id, paths }: { id: string; paths: string[] }): { files: (HostFile | null)[] } => ({
    files: paths.slice(0, MAX_ASKED).map((p) => {
      try {
        const found = named(id, p);
        return found && { path: found.path, size: found.file.size, modified: found.file.modificationTime ?? 0 };
      } catch {
        return null;
      }
    }),
  }),

  /** A piece of a file; without its bytes when the other device has this version of it. */
  'reply.file': async ({ id, path, offset, known }: { id: string; path: string; offset: number; known?: string }): Promise<Piece | null> => {
    const found = named(id, path);
    if (!found) return null;
    const { size, modificationTime } = found.file;
    const version = versionOf(size, modificationTime);
    const skip = size > MAX_FILE || (!offset && known === version);
    return { path: found.path, version, size, base64: skip ? '' : toBase64(await readPiece(found.file, offset)) };
  },
};
