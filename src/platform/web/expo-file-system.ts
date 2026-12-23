/**
 * expo-file-system for the desktop app's web build (metro.config.js swaps it in on web). The same
 * File / Directory / Paths API the phone uses, backed by the desktop's Rust host, so code written
 * against expo-file-system runs unchanged. What's synchronous on a phone is synchronous here too:
 * those calls are synchronous XHRs to the host on 127.0.0.1.
 *
 * Only what Clanker uses is implemented; the rest throws so it's noticed.
 */
import { desktopConfig, localFetch, localJson, localJsonSync, localSync, pickPaths } from '../desktop';

export enum EncodingType {
  UTF8 = 'utf8',
  Base64 = 'base64',
}

export enum FileMode {
  ReadWrite = 'rw',
  ReadOnly = 'r',
  WriteOnly = 'w',
  Append = 'wa',
  Truncate = 'wt',
}

export const DEFAULT_DEBOUNCE_MS = 100;

type Stat = { exists: boolean; dir: boolean; size: number; mtime: number; ctime: number };
type WriteOptions = { encoding?: EncodingType | 'utf8' | 'base64'; append?: boolean };
type CreateOptions = { intermediates?: boolean; overwrite?: boolean; idempotent?: boolean };
type RelocationOptions = { overwrite?: boolean };

// ---- URIs -----------------------------------------------------------------------------------

/** Percent-encodes a path segment the way the host's to_uri does, so both spell a path the same. */
const encodeSegment = (s: string) => encodeURIComponent(s).replace(/%(24|26|2B|2C|3B|3D|3A|40)/gi, (m) => decodeURIComponent(m));

function pathToUri(path: string) {
  let p = path.replace(/\\/g, '/');
  if (!p.startsWith('/')) p = `/${p}`;
  return `file://${p.split('/').map(encodeSegment).join('/')}`;
}

/** Joins expo-style constructor arguments: a URI, File or Directory, then path segments. */
function joinUris(parts: (string | File | Directory)[]) {
  let uri = '';
  for (const part of parts) {
    const s = typeof part === 'string' ? part : part.uri;
    if (!uri) {
      uri = /^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[a-z]:[\\/]/i.test(s) ? s : pathToUri(s);
      continue;
    }
    const tail = s
      .replace(/\\/g, '/')
      .split('/')
      .filter(Boolean)
      .map(encodeSegment)
      .join('/');
    if (tail) uri = `${uri.replace(/\/+$/, '')}/${tail}`;
  }
  return uri;
}

const trimSlash = (uri: string) => (uri.length > 8 ? uri.replace(/\/+$/, '') : uri);
const nameOf = (uri: string) => decodeURIComponent(trimSlash(uri).split('/').pop() ?? '');
const parentOf = (uri: string) => trimSlash(uri).replace(/\/[^/]*$/, '') + '/';

function checkUri(uri: string) {
  if (!/^file:/i.test(uri)) {
    throw new Error(`The desktop app reads only file:// paths, not "${uri.slice(0, 40)}".`);
  }
}

// ---- Stat cache -----------------------------------------------------------------------------

// `file.exists`, `file.size` and `file.modificationTime` read one after another are one request:
// a stat is remembered until the current task ends, or until this module changes a file.
const tickCache = new Map<string, Stat>();
let clearQueued = false;
function remember(uri: string, stat: Stat) {
  tickCache.set(trimSlash(uri), stat);
  if (!clearQueued) {
    clearQueued = true;
    setTimeout(() => {
      tickCache.clear();
      clearQueued = false;
    }, 0);
  }
}
function changed() {
  tickCache.clear();
}

function statOf(uri: string): Stat {
  const key = trimSlash(uri);
  const hit = tickCache.get(key);
  if (hit) return hit;
  const stat = localJsonSync<Stat>('/local/fs/stat', { path: uri });
  remember(key, stat);
  return stat;
}

const pathQuery = (uri: string, append = false) => `?path=${encodeURIComponent(uri)}${append ? '&append=1' : ''}`;

// ---- Encoding helpers -----------------------------------------------------------------------

function base64ToBytes(b64: string) {
  const bin = atob(b64.replace(/\s/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes: Uint8Array) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function toBody(content: string | Uint8Array | ArrayBuffer, options?: WriteOptions): Uint8Array {
  if (typeof content === 'string') {
    return options?.encoding === 'base64' ? base64ToBytes(content) : new TextEncoder().encode(content);
  }
  return content instanceof Uint8Array ? content : new Uint8Array(content);
}

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
  heic: 'image/heic', pdf: 'application/pdf', json: 'application/json', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv',
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', ts: 'text/plain', xml: 'application/xml',
  zip: 'application/zip', mp3: 'audio/mpeg', wav: 'audio/wav', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  gguf: 'application/octet-stream',
};

// ---- Downloads ------------------------------------------------------------------------------

type DownloadOptions = {
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** `totalBytes` is -1 when the server doesn't say. */
  onProgress?: (progress: { bytesWritten: number; totalBytes: number }) => void;
};

/**
 * A download that reports progress or can be stopped, which the host's own (/local/download) can't.
 * It's held in memory until it's whole, so one that stops leaves no partial file.
 */
async function downloadWatched(url: string, target: File, { headers, signal, onProgress }: DownloadOptions) {
  const res = await fetch(url, { headers, signal, credentials: 'omit' });
  if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
  const totalBytes = Number(res.headers.get('content-length')) || -1;
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let bytesWritten = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    bytesWritten += value.length;
    onProgress?.({ bytesWritten, totalBytes });
  }
  await localFetch(`/local/fs/write${pathQuery(target.uri)}`, { method: 'PUT', body: new Blob(chunks), signal });
}

// ---- File -----------------------------------------------------------------------------------

export class File {
  uri: string;

  constructor(...uris: (string | File | Directory)[]) {
    this.uri = trimSlash(joinUris(uris));
  }

  validatePath() {
    checkUri(this.uri);
  }

  get name() {
    return nameOf(this.uri);
  }
  get extension() {
    const m = this.name.match(/\.[^.]+$/);
    return m ? m[0] : '';
  }
  get parentDirectory(): Directory {
    return new Directory(parentOf(this.uri));
  }
  get exists() {
    const s = statOf(this.uri);
    return s.exists && !s.dir;
  }
  get size() {
    return statOf(this.uri).size;
  }
  get modificationTime(): number | null {
    const s = statOf(this.uri);
    return s.exists ? s.mtime : null;
  }
  get lastModified() {
    return this.modificationTime;
  }
  get creationTime(): number | null {
    const s = statOf(this.uri);
    return s.exists ? s.ctime : null;
  }
  get md5(): string | null {
    return null;
  }
  get type() {
    return MIME[this.extension.slice(1).toLowerCase()] ?? '';
  }
  get contentUri() {
    return this.uri;
  }

  info(_options?: { md5?: boolean }) {
    const s = statOf(this.uri);
    return s.exists
      ? { exists: true, uri: this.uri, size: s.size, modificationTime: s.mtime, creationTime: s.ctime }
      : { exists: false, uri: this.uri };
  }

  textSync() {
    checkUri(this.uri);
    return localSync('GET', `/local/fs/read${pathQuery(this.uri)}`, null, 'text').text;
  }
  async text() {
    checkUri(this.uri);
    return (await localFetch(`/local/fs/read${pathQuery(this.uri)}`)).text();
  }
  bytesSync(): Uint8Array<ArrayBuffer> {
    checkUri(this.uri);
    return localSync('GET', `/local/fs/read${pathQuery(this.uri)}`, null, true).bytes! as Uint8Array<ArrayBuffer>;
  }
  async bytes(): Promise<Uint8Array<ArrayBuffer>> {
    checkUri(this.uri);
    return new Uint8Array(await (await localFetch(`/local/fs/read${pathQuery(this.uri)}`)).arrayBuffer());
  }
  async arrayBuffer() {
    return (await this.bytes()).buffer;
  }
  async json() {
    return JSON.parse(await this.text());
  }
  base64Sync() {
    return bytesToBase64(this.bytesSync());
  }
  async base64() {
    return bytesToBase64(await this.bytes());
  }

  writeSync(content: string | Uint8Array | ArrayBuffer, options?: WriteOptions) {
    checkUri(this.uri);
    localSync('PUT', `/local/fs/write${pathQuery(this.uri, options?.append)}`, toBody(content, options));
    changed();
  }
  /** Synchronous underneath, as on a phone, so a read right after sees the new contents. */
  async write(content: string | Uint8Array | ArrayBuffer, options?: WriteOptions) {
    checkUri(this.uri);
    await localFetch(`/local/fs/write${pathQuery(this.uri, options?.append)}`, { method: 'PUT', body: toBody(content, options) as Uint8Array<ArrayBuffer> });
    changed();
  }

  create(options?: { intermediates?: boolean; overwrite?: boolean }) {
    localJsonSync('/local/fs/create', { path: this.uri, file: true, ...options });
    changed();
  }

  delete() {
    localJsonSync('/local/fs/delete', { path: this.uri });
    changed();
  }

  private relocate(op: 'copy' | 'move', destination: File | Directory, options?: RelocationOptions) {
    const into = destination instanceof Directory && destination.exists;
    const r = localJsonSync<{ uri: string }>(`/local/fs/${op}`, { from: this.uri, to: destination.uri, overwrite: !!options?.overwrite, into });
    changed();
    return trimSlash(r.uri);
  }
  copySync(destination: File | Directory, options?: RelocationOptions) {
    this.relocate('copy', destination, options);
  }
  async copy(destination: File | Directory, options?: RelocationOptions) {
    this.copySync(destination, options);
  }
  moveSync(destination: File | Directory, options?: RelocationOptions) {
    this.uri = this.relocate('move', destination, options);
  }
  async move(destination: File | Directory, options?: RelocationOptions) {
    this.moveSync(destination, options);
  }
  rename(newName: string) {
    const target = new File(this.parentDirectory, newName);
    this.uri = this.relocate('move', target);
  }

  writableStream(): WritableStream<Uint8Array> {
    let first = true;
    return new WritableStream<Uint8Array>({
      write: (chunk) => {
        this.writeSync(chunk, { append: !first });
        first = false;
      },
      close: () => {
        if (first) this.writeSync(new Uint8Array(0));
      },
    });
  }
  readableStream(): ReadableStream<Uint8Array<ArrayBuffer>> {
    const uri = this.uri;
    let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | undefined;
    return new ReadableStream<Uint8Array<ArrayBuffer>>({
      async pull(controller) {
        reader ??= (await localFetch(`/local/fs/read${pathQuery(uri)}`)).body!.getReader() as ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>;
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
    });
  }
  stream() {
    return this.readableStream();
  }

  open(): never {
    throw new Error('File handles are not available in the desktop app.');
  }
  async canPreview() {
    return false;
  }
  async preview() {
    await localJson('/local/open', { target: this.uri });
  }
  watch(): never {
    throw new Error('Watching files is not available in the desktop app.');
  }

  static async downloadFileAsync(url: string, destination: Directory | File, options?: DownloadOptions) {
    const target =
      destination instanceof Directory ? new File(destination, decodeURIComponent(new URL(url).pathname.split('/').pop() || 'download')) : destination;
    if (options?.signal || options?.onProgress) await downloadWatched(url, target, options);
    else await localJson('/local/download', { url, path: target.uri, headers: options?.headers ?? {} });
    changed();
    return target;
  }

  static async pickFileAsync(options?: { multipleFiles?: boolean; mimeTypes?: string | string[] }) {
    const picked = await pickPaths({ kind: 'files', multiple: !!options?.multipleFiles });
    if (!picked.length) return { result: null, canceled: true as const };
    const files = picked.map((p) => new File(p.uri));
    return { result: options?.multipleFiles ? files : files[0], canceled: false as const };
  }
}

// ---- Directory ------------------------------------------------------------------------------

export class Directory {
  uri: string;

  constructor(...uris: (string | File | Directory)[]) {
    this.uri = `${trimSlash(joinUris(uris))}/`;
  }

  validatePath() {
    checkUri(this.uri);
  }

  get name() {
    return nameOf(this.uri);
  }
  get parentDirectory(): Directory {
    return new Directory(parentOf(this.uri));
  }
  get exists() {
    const s = statOf(this.uri);
    return s.exists && s.dir;
  }
  get size(): number | null {
    return null;
  }

  info() {
    const s = statOf(this.uri);
    return s.exists ? { exists: true, uri: this.uri, modificationTime: s.mtime, creationTime: s.ctime, files: this.list().map((e) => e.name) } : { exists: false, uri: this.uri };
  }

  create(options?: CreateOptions) {
    localJsonSync('/local/fs/create', { path: this.uri, ...options });
    changed();
  }

  delete() {
    localJsonSync('/local/fs/delete', { path: this.uri });
    changed();
  }

  list(): (Directory | File)[] {
    const { entries } = localJsonSync<{ entries: { name: string; dir: boolean; size: number; mtime: number }[] }>('/local/fs/list', { path: this.uri });
    return entries.map((e) => {
      const item = e.dir ? new Directory(this, e.name) : new File(this, e.name);
      // The listing already says what a stat would; callers usually read size and time next.
      remember(item.uri, { exists: true, dir: e.dir, size: e.size, mtime: e.mtime, ctime: 0 });
      return item;
    });
  }

  listAsRecords() {
    return this.list().map((e) => ({ isDirectory: e instanceof Directory, uri: e.uri }));
  }

  createFile(name: string, _mimeType: string | null) {
    const file = new File(this, name);
    file.create();
    return file;
  }

  createDirectory(name: string) {
    const dir = new Directory(this, name);
    dir.create();
    return dir;
  }

  private relocate(op: 'copy' | 'move', destination: File | Directory, options?: RelocationOptions) {
    const into = destination instanceof Directory && destination.exists;
    const r = localJsonSync<{ uri: string }>(`/local/fs/${op}`, { from: this.uri, to: destination.uri, overwrite: !!options?.overwrite, into });
    changed();
    return `${trimSlash(r.uri)}/`;
  }
  copySync(destination: File | Directory, options?: RelocationOptions) {
    this.relocate('copy', destination, options);
  }
  async copy(destination: File | Directory, options?: RelocationOptions) {
    this.copySync(destination, options);
  }
  moveSync(destination: File | Directory, options?: RelocationOptions) {
    this.uri = this.relocate('move', destination, options);
  }
  async move(destination: File | Directory, options?: RelocationOptions) {
    this.moveSync(destination, options);
  }
  rename(newName: string) {
    this.uri = this.relocate('move', new Directory(this.parentDirectory, newName));
  }
  watch(): never {
    throw new Error('Watching folders is not available in the desktop app.');
  }

  static async pickDirectoryAsync(_initialUri?: string) {
    const [picked] = await pickPaths({ kind: 'folder' });
    if (!picked) throw new Error('No folder was chosen.');
    return new Directory(picked.uri);
  }
}

// ---- Paths ----------------------------------------------------------------------------------

function configDir(key: 'dataDir' | 'cacheDir') {
  const c = desktopConfig();
  if (!c) throw new Error('The file system needs the Clanker desktop app.');
  return new Directory(pathToUri(c[key]));
}

export class Paths {
  static get document() {
    return configDir('dataDir');
  }
  static get cache() {
    return configDir('cacheDir');
  }
  static get bundle() {
    return configDir('dataDir');
  }
  static get appleSharedContainers(): Record<string, Directory> {
    return {};
  }
  static get totalDiskSpace() {
    return Number.MAX_SAFE_INTEGER;
  }
  static get availableDiskSpace() {
    return Number.MAX_SAFE_INTEGER;
  }
  static info(...uris: string[]) {
    const s = statOf(joinUris(uris));
    return { exists: s.exists, isDirectory: s.exists ? s.dir : null };
  }
  static join(...parts: (string | File | Directory)[]) {
    return joinUris(parts);
  }
  static basename(path: string | File | Directory) {
    return nameOf(typeof path === 'string' ? path : path.uri);
  }
  static dirname(path: string | File | Directory) {
    return parentOf(typeof path === 'string' ? path : path.uri);
  }
  static extname(path: string | File | Directory) {
    return Paths.basename(path).match(/\.[^.]+$/)?.[0] ?? '';
  }
}

export class UploadTask {
  constructor() {
    throw new Error('Upload tasks are not available in the desktop app.');
  }
}
export class DownloadTask {
  constructor() {
    throw new Error('Download tasks are not available in the desktop app; use File.downloadFileAsync.');
  }
}
export enum UploadType {
  BINARY_CONTENT = 0,
  MULTIPART = 1,
}
