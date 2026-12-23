import { Directory, File, Paths } from 'expo-file-system';
import { desktopConfig, isDesktop, isWebClient, localJson, localJsonSync } from '@/platform/desktop';
import { isEngine, onMessage, post, toClients } from '@/platform/link';
import { useProjects } from '@/store/projects';

export type WorkspaceEntry = { path: string; size: number; modified: number };

/** The most files the desktop host lists at once. */
const MAX_LISTED = 20000;
type Listed = { entries: { path: string; size: number; mtime: number }[] };
const fromHost = (root: string, e: Listed['entries'][number]): WorkspaceEntry => ({ path: root ? `${root}/${e.path}` : e.path, size: e.size, modified: e.mtime });

/**
 * The folder a project keeps its files in on this computer, or undefined: on a phone, and for a
 * project not given a folder here (one made on another device, or before projects had folders).
 */
export function projectFolder(projectId: string): string | undefined {
  const c = desktopConfig();
  return c ? useProjects.getState().projects[projectId]?.folders?.[c.deviceId] : undefined;
}

/**
 * A folder the agent works in. Tools resolve every path against it and can't reach outside.
 * Each chat has its own, except chats in a project, which share the project's. `key` names it:
 * "chat:<id>", "project:<id>", or "shared" for the one folder chats used before that. "host:<chat id>"
 * is no workspace of an agent's: it has the copies of files from a chat that runs on another device.
 *
 * In the desktop app a project's workspace is a real folder the user chose on their computer
 * (`external`): the app never deletes it, and lists it as git would, leaving out ignored and hidden
 * files (node_modules, build output, .git).
 */
export class Workspace {
  constructor(readonly key: string) {}

  private cached?: { folder: string | undefined; dir: Directory };

  /** The user's own folder, for a project that has one on this computer. */
  get folder(): string | undefined {
    const [kind, id] = this.key.split(':');
    return kind === 'project' ? projectFolder(id) : undefined;
  }

  get external() {
    return !!this.folder;
  }

  get dir(): Directory {
    // Looked up each time (it's a map read), so a project given a folder moves its chats there.
    const folder = this.folder;
    if (this.cached && this.cached.folder === folder) return this.cached.dir;
    const [kind, id] = this.key.split(':');
    const dir = folder
      ? new Directory(folder)
      : kind === 'chat'
        ? new Directory(Paths.document, 'workspaces', 'chats', id)
        : kind === 'project'
          ? new Directory(Paths.document, 'workspaces', 'projects', id)
          : kind === 'host'
            ? new Directory(Paths.cache, 'reply-files', id)
            : new Directory(Paths.document, 'workspace');
    this.cached = { folder, dir };
    return dir;
  }

  ensure() {
    if (this.dir.exists) return;
    // A folder that went away (deleted, renamed, on a drive that isn't plugged in) isn't made
    // again somewhere the user no longer expects files.
    if (this.external) {
      throw new Error(`The project's folder ${this.folder} is missing. Choose its folder again in the project's settings.`);
    }
    this.dir.create({ intermediates: true });
  }

  /** ensure, without holding up the window on the desktop when the folder is there, as it nearly always is. */
  async ready() {
    if (isDesktop()) {
      const at = await localJson<{ exists: boolean; dir: boolean }>('/local/fs/stat', { path: this.dir.uri });
      if (at.exists && at.dir) return;
    }
    this.ensure();
  }

  /** Plain filesystem path of the workspace, for the shell's working directory. */
  path() {
    return decodeURIComponent(this.dir.uri.replace(/^file:\/\//, '')).replace(/\/+$/, '');
  }

  /**
   * Normalizes a model-supplied path to a workspace-relative one ("" is the root). Accepts
   * "a/b", "./a/b", "/a/b", "/workspace/a/b" and the workspace's real absolute path.
   */
  normalizePath(input: string) {
    let p = (input ?? '').trim().replace(/\\/g, '/');
    const real = this.path();
    if (p.startsWith('file://')) p = decodeURIComponent(p.slice(7));
    // A Windows path as the model writes it ("C:/x", or "C:\x" before the slashes were turned) is
    // "/C:/x" here; drive letters and names are matched without case, as Windows does.
    if (/^[A-Za-z]:\//.test(p)) p = `/${p}`;
    const windows = /^\/[A-Za-z]:\//.test(real);
    const same = (a: string, b: string) => (windows ? a.toLowerCase() === b.toLowerCase() : a === b);
    if (same(p, real) || same(p.slice(0, real.length + 1), real + '/')) p = p.slice(real.length);
    else if (/^\/[A-Za-z]:\//.test(p) || inAppFolder(p)) {
      throw new Error(`"${input}" is outside the workspace (${real.replace(/^\/(?=[A-Za-z]:\/)/, '')}).`);
    }
    p = p.replace(/^\/?workspace(?=\/|$)/, '').replace(/^~(?=\/|$)/, '');
    const parts: string[] = [];
    for (const seg of p.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (!parts.length) throw new Error(`"${input}" points outside the workspace.`);
        parts.pop();
      } else parts.push(seg);
    }
    return parts.join('/');
  }

  fileAt(path: string) {
    const rel = this.normalizePath(path);
    if (!rel) throw new Error('Expected a file path, got the workspace root.');
    return new File(this.dir, ...rel.split('/'));
  }

  dirAt(path: string) {
    const rel = this.normalizePath(path);
    return rel ? new Directory(this.dir, ...rel.split('/')) : this.dir;
  }

  /** Creates the parent folders of a workspace file path. */
  ensureParent(path: string) {
    this.ensure();
    const parent = this.normalizePath(path).split('/').slice(0, -1);
    if (parent.length) {
      const dir = new Directory(this.dir, ...parent);
      if (!dir.exists) dir.create({ intermediates: true });
    }
  }

  /** What's at a workspace path, hidden or not: a file, a folder, or nothing (or a path outside it). */
  kindAt(path: string): 'file' | 'folder' | null {
    try {
      const rel = this.normalizePath(path);
      if (!rel) return null;
      if (this.dirAt(rel).exists) return 'folder';
      if (this.fileAt(rel).exists) return 'file';
    } catch {
      // Outside the workspace, or not a path at all.
    }
    return null;
  }

  /** Every file under `path`, recursively, with workspace-relative paths. */
  walk(path = '', limit = 20000): WorkspaceEntry[] {
    if (!this.dir.exists) return [];
    const root = this.normalizePath(path);
    if (isDesktop()) {
      const dir = this.dirAt(root);
      if (!dir.exists) return [];
      const { entries } = localJsonSync<Listed>(this.lister, { path: dir.uri, limit: Math.min(limit, MAX_LISTED) });
      return entries.map((e) => fromHost(root, e));
    }
    return [...this.internalFiles(root, limit)];
  }

  /**
   * The desktop host's way of listing this workspace in one request: a folder of the user's own as
   * git would, as it may hold a project's dependencies; one of the app's in full, hidden files too.
   */
  private get lister() {
    return this.external ? '/local/fs/glob' : '/local/fs/walk';
  }

  private *internalFiles(root: string, limit: number) {
    let left = limit;
    function* visit(dir: Directory, prefix: string): Generator<WorkspaceEntry> {
      for (const entry of dir.list()) {
        if (left <= 0) return;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry instanceof Directory) yield* visit(entry, rel);
        else {
          left--;
          yield { path: rel, size: entry.size, modified: entry.modificationTime ?? 0 };
        }
      }
    }
    const dir = this.dirAt(root);
    if (dir.exists) yield* visit(dir, root);
  }

  /**
   * walk without holding up the app: on the desktop the host lists it in the background, on a phone
   * input and painting get time between batches of file stats. Anything that runs while an agent
   * works uses this one, since a big folder takes the best part of a second.
   */
  async walkAsync(path = '', limit = 20000, signal?: AbortSignal): Promise<WorkspaceEntry[]> {
    if (signal?.aborted) return [];
    if (isDesktop()) {
      const root = this.normalizePath(path);
      const dir = this.dirAt(root);
      try {
        const { entries } = await localJson<Listed>(this.lister, { path: dir.uri, limit: Math.min(limit, MAX_LISTED) });
        return signal?.aborted ? [] : entries.map((e) => fromHost(root, e));
      } catch (e) {
        // Nothing there to list, rather than something wrong.
        if (!dir.exists) return [];
        throw e;
      }
    }
    if (!this.dir.exists) return [];
    const root = this.normalizePath(path);
    const files: WorkspaceEntry[] = [];
    let start = Date.now();
    for (const entry of this.internalFiles(root, limit)) {
      files.push(entry);
      if (Date.now() - start < 6) continue;
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (signal?.aborted) return [];
      start = Date.now();
    }
    return files;
  }

  /**
   * Every file and folder in the workspace, folders before what they hold, up to `limit`. Hidden
   * ones (".skills", ".cache") and what is inside them are left out.
   */
  entries(limit = 2000): { path: string; folder: boolean; modified: number }[] {
    if (!this.dir.exists) return [];
    const out: { path: string; folder: boolean; modified: number }[] = [];
    if (this.external) {
      const folders = new Set<string>();
      for (const e of this.walk('', limit)) {
        const parts = e.path.split('/');
        for (let i = 1; i < parts.length; i++) {
          const folder = parts.slice(0, i).join('/');
          if (!folders.has(folder)) {
            folders.add(folder);
            out.push({ path: folder, folder: true, modified: 0 });
          }
        }
        out.push({ path: e.path, folder: false, modified: e.modified });
        if (out.length >= limit) break;
      }
      return out.slice(0, limit);
    }
    const visit = (dir: Directory, prefix: string) => {
      for (const entry of dir.list()) {
        if (out.length >= limit) return;
        if (entry.name.startsWith('.')) continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry instanceof Directory) {
          out.push({ path: rel, folder: true, modified: 0 });
          visit(entry, rel);
        } else out.push({ path: rel, folder: false, modified: entry.modificationTime ?? 0 });
      }
    };
    visit(this.dir, '');
    return out;
  }

  /**
   * On the desktop: the files and folders under `path`, listed by the host without holding up the
   * window, a level at a time, so `limit` cuts off only what is deepest.
   */
  async tree(path = '', limit = 5000): Promise<{ path: string; folder: boolean }[]> {
    const root = this.normalizePath(path);
    const dir = this.dirAt(root);
    if (!dir.exists) return [];
    const { entries } = await localJson<{ entries: { path: string; folder: boolean }[] }>('/local/fs/tree', { path: dir.uri, limit });
    return root ? entries.map((e) => ({ ...e, path: `${root}/${e.path}` })) : entries;
  }

  /** A workspace path for `name` that doesn't clash with an existing file: "a.pdf", "a (1).pdf", ... */
  freePath(name: string, dir = '') {
    const base = dir ? `${this.normalizePath(dir)}/` : '';
    const ext = name.match(/\.[^./]+$/)?.[0] ?? '';
    const stem = name.slice(0, name.length - ext.length);
    for (let i = 0; ; i++) {
      const candidate = `${base}${i ? `${stem} (${i})` : stem}${ext}`;
      if (!this.fileAt(candidate).exists) return candidate;
    }
  }

  /** Deletes the workspace and everything in it; never a folder of the user's own. */
  remove() {
    if (this.external) return;
    if (this.dir.exists) this.dir.delete();
  }
}

/**
 * Whether an absolute path is in the app's own folder (where other chats' workspaces are): such a
 * path, written by the model, means that place rather than a folder of that name in the workspace.
 */
function inAppFolder(p: string) {
  if (!p.startsWith('/')) return false;
  let root: string;
  try {
    root = decodeURIComponent(Paths.document.uri.replace(/^file:\/\//, '')).replace(/\/+$/, '');
  } catch {
    return false;
  }
  return !!root && (p === root || p.startsWith(`${root}/`));
}

/**
 * Where a file or folder of a workspace is on this device, as a model is told to write it: with
 * forward slashes, and a Windows drive letter at the start.
 */
export function absolutePath(workspace: string, path: string) {
  const root = new Workspace(workspace).path().replace(/^\/(?=[A-Za-z]:\/)/, '');
  return path ? `${root}/${path}` : root;
}

let filesVersion = 0;
const fileListeners = new Set<() => void>();
export function onWorkspaceFilesChanged(listener: () => void) {
  fileListeners.add(listener);
  return () => fileListeners.delete(listener);
}

function invalidateFiles() {
  filesVersion++;
  for (const listener of fileListeners) listener();
}

/** Bumped whenever files in a workspace may have changed, for caches of what's in them (see fileMentions). */
export const workspaceFilesVersion = () => filesVersion;

/** Call after writing, moving or deleting workspace files. */
export function workspaceFilesChanged() {
  invalidateFiles();
  // The desktop app's window and the web version's pages work on the same files.
  if (isEngine()) toClients({ t: 'files' });
  else if (isWebClient()) post({ t: 'files' });
}

onMessage('files', (m) => {
  invalidateFiles();
  if (isEngine()) toClients({ t: 'files' }, { except: m.from });
});

export const chatWorkspace = (conversationId: string) => new Workspace(`chat:${conversationId}`);
export const projectWorkspace = (projectId: string) => new Workspace(`project:${projectId}`);
/** Copies of files that replies name in a chat that runs on another device (see devices/replyFiles). */
export const hostWorkspace = (conversationId: string) => new Workspace(`host:${conversationId}`);
/** The one folder every chat shared before workspaces were per chat; those chats keep using it. */
export const sharedWorkspace = new Workspace('shared');

/** Every workspace folder that exists on the device, by key. */
export function allWorkspaces(): Workspace[] {
  const found: Workspace[] = sharedWorkspace.dir.exists ? [sharedWorkspace] : [];
  for (const kind of ['chats', 'projects'] as const) {
    const dir = new Directory(Paths.document, 'workspaces', kind);
    if (!dir.exists) continue;
    for (const entry of dir.list()) {
      if (entry instanceof Directory) found.push(new Workspace(`${kind === 'chats' ? 'chat' : 'project'}:${entry.name}`));
    }
  }
  return found;
}

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
