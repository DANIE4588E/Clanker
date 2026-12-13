import { AppState } from 'react-native';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { attachmentExists, readAttachmentBase64, writeAttachmentBase64 } from '@/lib/attachments';
import { jsonFileStorage, loadStub, uid } from '@/lib/storage';
import { allMessages, imagesOf, isWorking, useChats, type Conversation } from '@/store/chats';
import { devicesReady, useDevices, type PairedDevice } from '@/store/devices';
import { useProjects, type Project } from '@/store/projects';
import { DeviceError, RemoteDevice } from './client';

/**
 * Chat sync between this app and paired computers, directly (no cloud). Every chat and project has
 * a revision here that moves whenever it changes; a sync compares both sides' revisions with those
 * of the last sync with that device, then copies what changed on one side to the other. A chat
 * changed on both sides since then is kept twice: the newer version in place, the other as a copy.
 * Deleting on one side deletes on the other, unless the other changed it meanwhile.
 *
 * Synced: chats (with their attachments) and projects. Not synced: workspace files, settings, keys,
 * memories, chats with a remote backend, and a chat while a reply is being written in it.
 *
 * The device that starts a sync keeps the bookkeeping; the computer answering (lib/devices/rpc)
 * only reports and applies.
 */

/** "c:<chat id>" or "p:<project id>". */
type Key = string;

type PeerRecord = {
  /** Revisions here, and there, of each item as of the last sync with that device. */
  local: Record<Key, number>;
  remote: Record<Key, number>;
  at: number;
};

interface SyncState {
  revs: Record<Key, number>;
  /** When each item was deleted here. */
  deleted: Record<Key, number>;
  peers: Record<string, PeerRecord>;
}

const useSync = create<SyncState>()(
  persist(() => ({ revs: {}, deleted: {}, peers: {} }) as SyncState, { name: 'sync', storage: jsonFileStorage, version: 1 })
);

export type Manifest = {
  items: Record<Key, number>;
  deleted: Record<Key, number>;
  /** Items to leave alone this time: a reply is being written in them. */
  busy: Key[];
  canWrite?: boolean;
};

// ---- Revisions --------------------------------------------------------------------------------

let lastRev = 0;
const nextRev = () => (lastRev = Math.max(Date.now(), lastRev + 1));

/** Chats with a remote backend belong to that backend, so they stay on the device that has it. */
const syncable = (c: Conversation) => (c.backendId ?? 'local') === 'local';

const seen = new Map<Key, object>();
let tracking = false;

function track(items: Record<string, object>, prefix: 'c' | 'p') {
  const revs: Record<Key, number> = {};
  const deleted: Record<Key, number> = {};
  const present = new Set<Key>();
  for (const [id, item] of Object.entries(items)) {
    const key = `${prefix}:${id}`;
    present.add(key);
    if (seen.get(key) === item) continue;
    // While a reply streams the chat changes with every word: it gets its revision once it's done.
    if (prefix === 'c' && isWorking(item as Conversation)) continue;
    seen.set(key, item);
    revs[key] = nextRev();
  }
  for (const key of seen.keys()) {
    if (key.startsWith(`${prefix}:`) && !present.has(key)) {
      seen.delete(key);
      deleted[key] = nextRev();
    }
  }
  if (!Object.keys(revs).length && !Object.keys(deleted).length) return;
  useSync.setState((s) => {
    const nextDeleted = { ...s.deleted, ...deleted };
    for (const key of Object.keys(revs)) delete nextDeleted[key];
    const nextRevs = { ...s.revs, ...revs };
    for (const key of Object.keys(deleted)) delete nextRevs[key];
    return { revs: nextRevs, deleted: nextDeleted };
  });
}

const hydrated = (store: { persist: { hasHydrated: () => boolean; onFinishHydration: (fn: () => void) => () => void } }) =>
  new Promise<void>((resolve) => {
    if (store.persist.hasHydrated()) resolve();
    else {
      const off = store.persist.onFinishHydration(() => {
        off();
        resolve();
      });
    }
  });

/** Starts keeping revisions. Items that changed while the app was closed count from their saved ones. */
async function startTracking() {
  if (tracking) return;
  tracking = true;
  await Promise.all([hydrated(useChats), hydrated(useProjects), hydrated(useSync)]);
  const { revs, deleted } = useSync.getState();
  lastRev = Math.max(lastRev, ...Object.values(revs), ...Object.values(deleted), 0);
  const firstRevs: Record<Key, number> = {};
  const gone: Record<Key, number> = {};
  const baseline = (items: Record<string, object>, prefix: 'c' | 'p') => {
    for (const [id, item] of Object.entries(items)) {
      const key = `${prefix}:${id}`;
      seen.set(key, item);
      if (revs[key] === undefined) firstRevs[key] = nextRev();
    }
  };
  baseline(useChats.getState().conversations, 'c');
  baseline(useProjects.getState().projects, 'p');
  // Revisions of items deleted while the app was closed (or before sync existed) become deletions.
  for (const key of Object.keys(revs)) if (!seen.has(key)) gone[key] = nextRev();
  if (Object.keys(firstRevs).length || Object.keys(gone).length) {
    useSync.setState((s) => {
      const nextRevs = { ...s.revs, ...firstRevs };
      for (const key of Object.keys(gone)) delete nextRevs[key];
      return { revs: nextRevs, deleted: { ...s.deleted, ...gone } };
    });
  }
  useChats.subscribe((s) => track(s.conversations, 'c'));
  useProjects.subscribe((s) => track(s.projects, 'p'));
}

// ---- What both sides answer ------------------------------------------------------------------

/** This side's items and deletions, for the other side to compare with. */
export function manifest(): Manifest {
  const { revs, deleted } = useSync.getState();
  const chats = useChats.getState().conversations;
  const items: Record<Key, number> = {};
  const busy: Key[] = [];
  for (const [key, rev] of Object.entries(revs)) {
    if (key.startsWith('c:')) {
      const c = chats[key.slice(2)];
      if (!c || !syncable(c)) continue;
      if (isWorking(c)) busy.push(key);
    }
    items[key] = rev;
  }
  for (const c of Object.values(chats)) if (syncable(c) && isWorking(c) && !busy.includes(`c:${c.id}`)) busy.push(`c:${c.id}`);
  return { items, deleted, busy };
}

/** Fields that only mean something on the device that has them. */
export function forExport(c: Conversation): Conversation {
  loadStub(c);
  const { observed: _o, queue: _q, unread: _u, ...rest } = c;
  return JSON.parse(JSON.stringify(rest));
}

export function exportItems(keys: Key[]) {
  const chats: Conversation[] = [];
  const projects: Project[] = [];
  const conversations = useChats.getState().conversations;
  const all = useProjects.getState().projects;
  for (const key of keys) {
    if (key.startsWith('c:') && conversations[key.slice(2)]) chats.push(forExport(conversations[key.slice(2)]));
    if (key.startsWith('p:') && all[key.slice(2)]) projects.push(all[key.slice(2)]);
  }
  return { chats, projects };
}

/** Attachment files the chats use that aren't stored here. */
function missingFiles(chats: Conversation[]) {
  const files = new Set<string>();
  for (const c of chats) for (const f of imagesOf(allMessages(c))) if (!attachmentExists(f)) files.add(f);
  return [...files];
}

/**
 * Puts a chat from the other side in place, keeping what only matters here. A chat a reply is being
 * written in here is left alone, unless `live` (a reply being written there, see handoff).
 */
export function applyChat(c: Conversation, live = false) {
  const local = useChats.getState().conversations[c.id];
  if (local && isWorking(local) && !live) return false;
  useChats.getState().insert({
    ...c,
    ...(local?.observed ? { observed: local.observed } : {}),
    ...(local?.queue ? { queue: local.queue } : {}),
    // A chat that arrives with a new reply shows as unread, as a reply here would.
    ...((local ? local.messages.length < c.messages.length : c.messages.length > 0) ? { unread: true as const } : {}),
  });
  return true;
}

function applyProject(p: Project) {
  useProjects.setState((s) => ({ projects: { ...s.projects, [p.id]: p } }));
}

function deleteHere(key: Key) {
  const id = key.slice(2);
  if (key.startsWith('c:')) {
    const c = useChats.getState().conversations[id];
    if (c && !isWorking(c)) useChats.getState().remove(id);
  } else if (useProjects.getState().projects[id]) {
    useProjects.getState().remove(id);
  }
}

/** Applies what the other side sent; answers with the new revisions here and the attachments it should send. */
export function importItems(body: { chats?: Conversation[]; projects?: Project[]; deleted?: Key[] }) {
  for (const p of body.projects ?? []) applyProject(p);
  for (const c of body.chats ?? []) applyChat(c);
  for (const key of body.deleted ?? []) deleteHere(key);
  const { revs, deleted } = useSync.getState();
  const keys = [...(body.chats ?? []).map((c) => `c:${c.id}`), ...(body.projects ?? []).map((p) => `p:${p.id}`), ...(body.deleted ?? [])];
  return { revs: Object.fromEntries(keys.map((k) => [k, revs[k] ?? -(deleted[k] ?? 0)])), missing: missingFiles(body.chats ?? []) };
}

export const readFile = (file: string) => (attachmentExists(file) ? readAttachmentBase64(file) : null);
export const writeFile = (file: string, base64: string) => writeAttachmentBase64(file, base64);

// ---- Starting a sync -------------------------------------------------------------------------

type Plan = { pull: Key[]; push: Key[]; deleteThere: Key[]; deleteHere: Key[]; conflicts: Key[] };

function planSync(here: Manifest, there: Manifest, peer: PeerRecord): Plan {
  const plan: Plan = { pull: [], push: [], deleteThere: [], deleteHere: [], conflicts: [] };
  const busy = new Set([...here.busy, ...there.busy]);
  const keys = new Set([...Object.keys(here.items), ...Object.keys(there.items), ...Object.keys(peer.local), ...Object.keys(peer.remote)]);
  for (const key of keys) {
    if (busy.has(key)) continue;
    const l = here.items[key];
    const r = there.items[key];
    const seenL = peer.local[key];
    const seenR = peer.remote[key];
    const lChanged = l !== undefined ? l !== seenL : seenL !== undefined;
    const rChanged = r !== undefined ? r !== seenR : seenR !== undefined;
    if (l !== undefined && r !== undefined) {
      if (lChanged && rChanged) plan.conflicts.push(key);
      else if (lChanged) plan.push.push(key);
      else if (rChanged) plan.pull.push(key);
    } else if (l !== undefined) {
      // Not there: never was (push), or deleted there (follow, unless it changed here since).
      if (seenR === undefined || lChanged) plan.push.push(key);
      else plan.deleteHere.push(key);
    } else if (r !== undefined) {
      if (seenL === undefined || rChanged) plan.pull.push(key);
      else plan.deleteThere.push(key);
    }
  }
  return plan;
}

const BATCH = 15;
const chunks = <T,>(list: T[], size = BATCH) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

export type SyncStatus = { running: boolean; at?: number; error?: string; pulled?: number; pushed?: number };
export const useSyncStatus = create<Record<string, SyncStatus>>()(() => ({}));
const setStatus = (id: string, patch: Partial<SyncStatus>) =>
  useSyncStatus.setState((s) => ({ [id]: { ...(s[id] ?? { running: false }), ...patch } }));

/** Copies the other side's version of a chat changed on both sides in as a new chat, so neither is lost. */
function keepAsCopy(c: Conversation, from: string) {
  const id = uid();
  useChats.getState().insert({ ...c, id, title: `${c.title} (from ${from})`, unread: true });
}

export async function pullFiles(client: RemoteDevice, chats: Conversation[]) {
  for (const file of missingFiles(chats)) {
    const r = await client.app<{ base64: string | null }>('sync.file.get', { file }).catch(() => null);
    if (r?.base64) writeFile(file, r.base64);
  }
}

export async function pushFiles(client: RemoteDevice, files: string[]) {
  for (const file of files) {
    const base64 = readFile(file);
    if (base64) await client.app('sync.file.put', { file, base64 }).catch(() => {});
  }
}

const running = new Map<string, Promise<void>>();

/** Syncs chats with one paired computer. Only one sync with a device runs at a time. */
export function syncWith(device: PairedDevice, only?: Key[]): Promise<void> {
  const current = running.get(device.id);
  if (current) return current;
  const run = doSync(device, only).finally(() => running.delete(device.id));
  running.set(device.id, run);
  return run;
}

async function doSync(device: PairedDevice, only?: Key[]) {
  await startTracking();
  const client = new RemoteDevice(device);
  setStatus(device.id, { running: true });
  try {
    const there = await client.app<Manifest>('sync.manifest', {});
    const here = manifest();
    const peer: PeerRecord = useSync.getState().peers[device.id] ?? { local: {}, remote: {}, at: 0 };
    const plan = planSync(here, there, peer);
    if (only) {
      const keep = new Set(only);
      for (const list of Object.values(plan) as Key[][]) list.splice(0, list.length, ...list.filter((k) => keep.has(k)));
    }
    if (!there.canWrite) {
      // That computer lets this app read only: it can only bring chats here.
      plan.push = [];
      plan.deleteThere = [];
      plan.pull.push(...plan.conflicts);
      plan.conflicts = [];
    }
    const record: PeerRecord = { local: { ...peer.local }, remote: { ...peer.remote }, at: Date.now() };
    const settle = (key: Key, remoteRev: number | undefined) => {
      const local = useSync.getState().revs[key];
      if (local === undefined) delete record.local[key];
      else record.local[key] = local;
      if (remoteRev === undefined || remoteRev < 0) delete record.remote[key];
      else record.remote[key] = remoteRev;
    };

    // Changed on both sides: the newer goes in place on both, the other is kept as a copy here
    // (and reaches the other side as a new chat next time).
    for (const key of plan.conflicts) {
      if (key.startsWith('p:')) {
        (there.items[key] > here.items[key] ? plan.pull : plan.push).push(key);
        continue;
      }
      const theirs = (await client.app<{ chats: Conversation[] }>('sync.get', { keys: [key] })).chats[0];
      const ours = exportItems([key]).chats[0];
      if (!theirs || !ours) continue;
      if (JSON.stringify(theirs.messages) === JSON.stringify(ours.messages)) {
        plan.pull.push(key);
        continue;
      }
      const theirsNewer = there.items[key] > here.items[key];
      if (theirsNewer) {
        keepAsCopy(ours, 'this device');
        plan.pull.push(key);
      } else {
        await pullFiles(client, [theirs]);
        keepAsCopy(theirs, device.name);
        plan.push.push(key);
      }
    }

    let pulled = 0;
    for (const keys of chunks(plan.pull)) {
      const got = await client.app<{ chats: Conversation[]; projects: Project[] }>('sync.get', { keys });
      await pullFiles(client, got.chats);
      for (const p of got.projects) applyProject(p);
      const skipped = new Set<Key>();
      for (const c of got.chats) {
        if (applyChat(c)) pulled++;
        else skipped.add(`c:${c.id}`);
      }
      // A chat a reply started in meanwhile keeps its version here, to compare next time.
      for (const key of keys) if (!skipped.has(key)) settle(key, there.items[key]);
    }
    for (const key of plan.deleteHere) {
      deleteHere(key);
      settle(key, undefined);
    }

    let pushed = 0;
    const pushKeys = [...plan.push, ...plan.deleteThere];
    for (const keys of chunks(pushKeys)) {
      const items = exportItems(keys.filter((k) => plan.push.includes(k)));
      const deleted = keys.filter((k) => plan.deleteThere.includes(k));
      const r = await client.app<{ revs: Record<Key, number>; missing: string[] }>('sync.put', { ...items, deleted });
      await pushFiles(client, r.missing);
      for (const key of keys) settle(key, r.revs[key]);
      pushed += items.chats.length;
    }

    useSync.setState((s) => ({ peers: { ...s.peers, [device.id]: record } }));
    setStatus(device.id, { running: false, at: Date.now(), error: undefined, pulled, pushed });
  } catch (e) {
    setStatus(device.id, { running: false, error: e instanceof DeviceError && e.code === 'unreachable' ? 'Offline' : e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

/** After a reply here or there, records both sides as in step for one chat (see handoff). */
export function markInStep(deviceId: string, key: Key, remoteRev: number) {
  const local = useSync.getState().revs[key];
  useSync.setState((s) => {
    const peer = s.peers[deviceId] ?? { local: {}, remote: {}, at: 0 };
    return {
      peers: {
        ...s.peers,
        [deviceId]: { ...peer, local: { ...peer.local, ...(local !== undefined ? { [key]: local } : {}) }, remote: { ...peer.remote, [key]: remoteRev } },
      },
    };
  });
}

export const revisionOf = (key: Key) => useSync.getState().revs[key];

/** Syncs with every paired computer that has sync on, quietly: offline ones are tried next time. */
export async function syncAll() {
  await devicesReady();
  await Promise.all(useDevices.getState().devices.filter((d) => d.sync).map((d) => syncWith(d).catch(() => {})));
}

let started = false;

/**
 * Keeps chats in sync while the app runs: at launch, on coming back to the foreground, a little
 * after each reply finishes, and every few minutes.
 */
export function startChatSync() {
  if (started) return;
  started = true;
  void startTracking();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = (ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (AppState.currentState === 'active' || AppState.currentState == null) void syncAll();
    }, ms);
  };
  soon(3000);
  AppState.addEventListener('change', (state) => state === 'active' && soon(500));
  setInterval(() => soon(0), 5 * 60 * 1000);
  // A reply that finished, or a chat added, renamed or deleted: sync in a moment, once things settle.
  useSync.subscribe((s, prev) => {
    if (s.revs !== prev.revs || s.deleted !== prev.deleted) {
      if (useDevices.getState().devices.some((d) => d.sync)) soon(4000);
    }
  });
}

export { startTracking as startSyncTracking };
