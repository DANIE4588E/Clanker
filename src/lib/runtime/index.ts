import { uid } from '../storage';
import type { Workspace } from '../workspace';

export type ScriptLanguage = 'python' | 'javascript';

export type ScriptResult = {
  stdout: string;
  stderr: string;
  /** Value of the last Python expression, or what the JavaScript returned. */
  value?: string;
  error?: string;
  /** Workspace paths the script created or changed. */
  written: string[];
  deleted: string[];
  /** Workspace files too large to copy into the runtime before the run. */
  skipped: string[];
};

type ResultMessage = {
  type: 'result';
  id: string;
  stdout: string;
  stderr: string;
  value?: string;
  error?: string;
  files: Record<string, string>;
  deleted: string[];
  fatal?: boolean;
};

type Pending = {
  worker: string;
  started: () => void;
  resolve: (r: ResultMessage) => void;
  reject: (e: Error) => void;
};

// Each file is base64'd through the WebView bridge, so keep copies bounded.
const MAX_SYNC_FILE = 25 * 1024 * 1024;
const MAX_SYNC_TOTAL = 60 * 1024 * 1024;

let inject: ((js: string) => void) | null = null;
/**
 * Hands a run to the page as it is, on the desktop, where the page shares the window's process and
 * thread: files go as bytes. As code to inject, tens of megabytes of workspace became several
 * base64 copies in the window's memory, and froze it while they were built and parsed.
 */
let direct: ((payload: object) => void) | null = null;
let ready = false;
let readyWaiters: (() => void)[] = [];
const pending = new Map<string, Pending>();
// Per worker: the workspace it holds a copy of, and the signature (mtime:size) of each file as
// last copied into it.
const synced = new Map<string, { workspace: string; folder?: string; files: Map<string, string> }>();
// Per worker: the tail of its run queue. A worker runs one script at a time.
const queues = new Map<string, Promise<unknown>>();

// The host keeps one immutable input snapshot for fresh JS jobs. Concurrent jobs bypass
// it so neither has to wait for the other or risk applying a delta to the wrong snapshot.
const JOB_INPUTS = 'javascript-job-inputs';
let snapshotBusy = false;

/**
 * Ordinary runs get a worker per language and workspace, so code from one chat never shares a
 * global scope (patched builtins, wrapped handlers) with another chat's runs. At most this many
 * stay warm per language, so going back and forth between a couple of chats stays fast; the
 * least recently used idle one is terminated past that. Background jobs get their own worker,
 * freed when they end, and aren't counted.
 */
const MAX_WARM_PER_LANGUAGE = 2;
// Per language: its ordinary workers, least recently used first.
const warm: Record<ScriptLanguage, string[]> = { python: [], javascript: [] };

function workerKey(lang: ScriptLanguage, ws: Workspace) {
  return `${lang}:${ws.key}`;
}

/** Terminates the least recently used idle workers of `lang` past the limit. */
function trimWarm(lang: ScriptLanguage) {
  const list = warm[lang];
  for (let i = 0; list.length > MAX_WARM_PER_LANGUAGE && i < list.length; ) {
    const key = list[i];
    // Busy: a run on it is queued or under way.
    if (queues.has(key)) i++;
    else releaseWorker(key);
  }
}

/** Marks an ordinary worker as just used. */
function touchWarm(lang: ScriptLanguage, key: string) {
  const list = warm[lang];
  const at = list.indexOf(key);
  if (at >= 0) list.splice(at, 1);
  list.push(key);
  trimWarm(lang);
}

/**
 * What the worker holds of `ws`. A worker that last ran for another workspace (or whose state is
 * unknown) is told to wipe its copy, so one chat's files never show up in another's scripts.
 */
function syncedFor(worker: string, ws: Workspace) {
  const known = synced.get(worker);
  const folder = ws.folder;
  if (known?.workspace === ws.key && known.folder === folder) return { files: known.files, reset: false };
  const files = new Map<string, string>();
  synced.set(worker, { workspace: ws.key, folder, files });
  return { files, reset: true };
}

function failAll(worker: string | null, error: string) {
  for (const [id, p] of pending) {
    if (worker && p.worker !== worker) continue;
    pending.delete(id);
    p.reject(new Error(error));
  }
  if (worker) synced.delete(worker);
  else {
    synced.clear();
    warm.python = [];
    warm.javascript = [];
  }
}

// Scripts running or waiting to, for the host component: its web view is only up while there are some.
let runs = 0;
const busyListeners = new Set<() => void>();

function countRuns(change: 1 | -1) {
  const before = runs > 0;
  runs += change;
  if (runs > 0 !== before) for (const l of busyListeners) l();
}

export const runtimeBusy = () => runs > 0;
export function onRuntimeBusy(listener: () => void) {
  busyListeners.add(listener);
  return () => void busyListeners.delete(listener);
}

/** Called by the host component with a function that runs JS in the page (and one that hands it a run whole, where it can), or null on unmount. */
export function attachRuntime(fn: ((js: string) => void) | null, run?: (payload: object) => void) {
  inject = fn;
  direct = (fn && run) || null;
  if (!fn) {
    ready = false;
    failAll(null, 'The script runtime was closed.');
  }
}

/** The page reloaded (or its process died); everything inside it is gone. */
export function resetRuntime(reason: string) {
  ready = false;
  failAll(null, reason);
}

export function handleRuntimeMessage(data: string) {
  let msg: { type: string; id?: string; worker?: string; error?: string };
  try {
    msg = JSON.parse(data);
  } catch {
    return;
  }
  if (msg.type === 'ready') {
    // A fresh page has no workers.
    synced.clear();
    warm.python = [];
    warm.javascript = [];
    ready = true;
    readyWaiters.forEach((w) => w());
    readyWaiters = [];
  } else if (msg.type === 'crash' && msg.worker) {
    failAll(msg.worker, `The script runtime crashed: ${msg.error ?? 'unknown error'}`);
  } else if ((msg.type === 'result' || msg.type === 'started') && msg.id) {
    const p = pending.get(msg.id);
    // The page stamps each result with the worker it came from, so a script can't settle a run
    // that belongs to another worker (another chat's) by posting a result with its id.
    if (!p || msg.worker !== p.worker) return;
    if (msg.type === 'started') return p.started();
    pending.delete(msg.id);
    p.resolve(msg as ResultMessage);
  }
}

function waitReady(timeoutMs: number) {
  if (ready && inject) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The script runtime did not start.')), timeoutMs);
    readyWaiters.push(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Terminates a worker; the next run on its key starts a fresh one. */
export function releaseWorker(worker: string) {
  inject?.(`window.__clanker && window.__clanker.kill(${JSON.stringify(worker)}); true;`);
  synced.delete(worker);
  for (const list of Object.values(warm)) {
    const at = list.indexOf(worker);
    if (at >= 0) list.splice(at, 1);
  }
}

/**
 * Forgets what the workers hold of `paths` in `ws`, so the next run sends them again. For files the
 * app changed itself (edit_file, write_file): change detection is by modified time and size, and an
 * edit that keeps the size inside the clock's resolution would otherwise leave a stale copy, which a
 * script could then read, patch and write back over the edit.
 */
export function forgetSynced(ws: Workspace, paths: string[]) {
  if (!paths.length) return;
  const rels = paths.map((p) => ws.normalizePath(p));
  for (const entry of synced.values()) {
    if (entry.workspace !== ws.key || entry.folder !== ws.folder) continue;
    for (const rel of rels) entry.files.delete(rel);
  }
}

/** Copies workspace files that changed since the worker's last run into it. */
async function collectChanges(worker: string, ws: Workspace, inputs?: string[], signal?: AbortSignal) {
  const { files: known, reset } = syncedFor(worker, ws);
  const selected = inputs && new Set(inputs.map((path) => ws.normalizePath(path)));
  const entries = selected?.size === 0 ? [] : await ws.walkAsync();
  const present = new Set<string>();
  const files: Record<string, string | Uint8Array> = Object.create(null);
  const skipped: string[] = [];
  let total = 0;
  for (const e of entries) {
    if (signal?.aborted) throw new Error('Stopped.');
    if (selected && !selected.has(e.path)) continue;
    const sig = `${e.modified}:${e.size}`;
    const unchanged = known.get(e.path) === sig && (worker !== JOB_INPUTS || e.modified > 0);
    if (unchanged && worker !== JOB_INPUTS) {
      present.add(e.path);
      continue;
    }
    if (e.size > MAX_SYNC_FILE || total + e.size > MAX_SYNC_TOTAL) {
      skipped.push(e.path);
      continue;
    }
    present.add(e.path);
    total += e.size;
    if (unchanged) continue;
    try {
      const file = ws.fileAt(e.path);
      files[e.path] = direct ? await file.bytes() : await file.base64();
    } catch (error) {
      // A build or another program may delete a file after it was listed: then it is simply gone,
      // which must not fail a script that never asked for it.
      if (selected || ws.fileAt(e.path).exists) throw error;
      present.delete(e.path);
      total -= e.size;
      continue;
    }
    known.set(e.path, sig);
  }
  const deleted = [...known.keys()].filter((p) => !present.has(p));
  deleted.forEach((p) => known.delete(p));
  return { files, deleted, skipped, reset };
}

/** Writes the script's changes back to the workspace and records them as in sync. */
async function applyChanges(worker: string, ws: Workspace, msg: ResultMessage) {
  const known = syncedFor(worker, ws).files;
  const written: string[] = [];
  for (const [path, b64] of Object.entries(msg.files)) {
    try {
      ws.ensureParent(path);
      const file = ws.fileAt(path);
      await file.write(b64, { encoding: 'base64' });
      known.set(path, `${file.modificationTime ?? 0}:${file.size}`);
      written.push(path);
    } catch (e) {
      msg.stderr += `\n[could not save ${path}: ${e instanceof Error ? e.message : String(e)}]`;
    }
  }
  const deleted: string[] = [];
  for (const path of msg.deleted) {
    // The worker has already removed its copy. Resend the disk version if deletion fails.
    known.delete(path);
    try {
      const file = ws.fileAt(path);
      if (file.exists) file.delete();
      deleted.push(path);
    } catch (e) {
      const problem = `Could not delete ${path}: ${e instanceof Error ? e.message : String(e)}`;
      msg.error = msg.error ? `${msg.error}\n${problem}` : problem;
    }
  }
  return { written, deleted };
}

type RunOptions = {
  lang: ScriptLanguage;
  code: string;
  packages?: string[];
  timeoutMs: number;
  signal?: AbortSignal;
  worker?: string;
  inputs?: string[];
  /** The workspace the script runs in. */
  workspace: Workspace;
};

/**
 * Runs Python or JavaScript in the sandboxed WebView runtime against a copy of the workspace.
 * `worker` names the worker to use (default: the one for this language and workspace, kept warm
 * for the workspace's next run); a run waits for any earlier run on the same worker, and its
 * timeout starts once it begins.
 */
export async function runScript(opts: RunOptions): Promise<ScriptResult> {
  countRuns(1);
  const pooled = !opts.worker;
  const worker = opts.worker ?? workerKey(opts.lang, opts.workspace);
  const previous = queues.get(worker) ?? Promise.resolve();
  const run = previous.catch(() => {}).then(async () => {
    const snapshot = !pooled && opts.lang === 'javascript' && !snapshotBusy && !opts.inputs;
    if (snapshot) snapshotBusy = true;
    const source = snapshot ? JOB_INPUTS : worker;
    try {
      return await execute(worker, opts, source);
    } catch (error) {
      // A partial read or interrupted dispatch must never count as a completed sync.
      synced.delete(source);
      throw error;
    } finally {
      if (snapshot) snapshotBusy = false;
    }
  });
  queues.set(worker, run);
  // After queueing, so the trim this does counts this worker as busy.
  if (pooled) touchWarm(opts.lang, worker);
  try {
    return await run;
  } finally {
    if (queues.get(worker) === run) queues.delete(worker);
    // A worker that was busy when it fell past the limit can go now.
    if (pooled) trimWarm(opts.lang);
    countRuns(-1);
  }
}

async function execute(worker: string, opts: RunOptions, source: string): Promise<ScriptResult> {
  if (opts.signal?.aborted) throw new Error('Stopped by the user.');
  await waitReady(15_000);
  if (opts.signal?.aborted) throw new Error('Stopped.');
  const { lang } = opts;
  const { files, deleted, skipped, reset } = await collectChanges(source, opts.workspace, opts.inputs, opts.signal);
  if (opts.signal?.aborted || !ready || !inject || !synced.has(source)) {
    releaseWorker(worker);
    throw new Error(opts.signal?.aborted ? 'Stopped.' : 'The runtime restarted during workspace sync.');
  }
  const id = uid();

  const msg = await new Promise<ResultMessage>((resolve, reject) => {
    const finish = (fn: () => void) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    let started = lang !== 'javascript';
    const timeout = () => {
      pending.delete(id);
      releaseWorker(worker);
      const reason = !started
        ? `Timed out after ${opts.timeoutMs / 1000}s before the JavaScript worker acknowledged the run (${Object.keys(files).length} files sent).`
        : `Timed out after ${Math.round(opts.timeoutMs / 1000)}s; the ${lang} worker was restarted.`;
      finish(() => reject(new Error(reason)));
    };
    const timer = setTimeout(timeout, opts.timeoutMs);
    const onAbort = () => {
      pending.delete(id);
      releaseWorker(worker);
      finish(() => reject(new Error('Stopped.')));
    };
    opts.signal?.addEventListener('abort', onAbort);
    pending.set(id, {
      worker,
      started: () => {
        started = true;
      },
      resolve: (r) => finish(() => resolve(r)),
      reject: (e) => finish(() => reject(e)),
    });
    const payload = {
      type: 'run', id, worker, lang, snapshot: source === JOB_INPUTS,
      code: opts.code, packages: opts.packages ?? [], files, deleted, reset,
    };
    try {
      if (direct) direct(payload);
      else inject!(`window.__clanker.run(${JSON.stringify(payload)}); true;`);
    } catch (e) {
      pending.delete(id);
      finish(() => reject(e));
    }
  });

  if (msg.fatal) releaseWorker(worker);
  const changes = await applyChanges(worker, opts.workspace, msg);
  return {
    stdout: msg.stdout,
    stderr: msg.stderr,
    value: msg.value,
    error: msg.error,
    written: changes.written,
    deleted: changes.deleted,
    skipped,
  };
}
