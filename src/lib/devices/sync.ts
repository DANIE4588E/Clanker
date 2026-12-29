import { AppState } from 'react-native';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { attachmentExists } from '@/lib/attachments';
import { mirror } from '@/lib/mirror';
import { workspaceKeyOf } from '@/lib/projects';
import { endpointHeaderSecrets } from '@/lib/secrets';
import { apiKeys, jsonFileStorage } from '@/lib/storage';
import { searchKeyId } from '@/lib/tools/web';
import { allWorkspaces, onWorkspaceFilesChanged, workspaceFilesVersion } from '@/lib/workspace';
import { isDesktop } from '@/platform/desktop';
import { engineAsync, engineSync } from '@/platform/link';
import { boardFiles, useBoards, type Board } from '@/store/boards';
import { allMessages, imagesOf, useChats, type Conversation } from '@/store/chats';
import { devicesReady, selfDeviceId, useDevices, type PairedDevice } from '@/store/devices';
import { pluginSecretsReady } from '@/store/plugins';
import { useProjects } from '@/store/projects';
import type { SearchProvider } from '@/store/settings';
import { DeviceError, RemoteDevice } from './client';
import { ATTACHMENTS, fileHandlers, listing, pullFile, pushFile, signature, syncsPlace, syncWorkspace, type Call } from './files';
import { sha256HexText } from './hashing';
import { keepUsageLedger, publishUsage } from './ledger';
import { canonical } from './merge';
import type { Agent } from '../agent/core';
import { newerHere, planSync, type Key, type Manifest, type Match } from './plan';
import { checkAll, isOnline, onReached } from './reach';
import { fingerprint, idOf, inOrder, isQuiet, joinSameEndpoints, kindOf, searchKeyIds, sourceOf, SOURCES, type Source } from './sources';
import { noHold } from './timers';

/**
 * Keeps paired devices in step, directly between them: chats, projects, their files, providers,
 * settings, memories, skills, plugins and what was put into widgets (see ./sources). Each item has a revision here that moves
 * when it changes. A sync compares both devices' revisions with those of the last sync (./plan),
 * copies what changed on one side, and joins what changed on both: a chat becomes one with versions
 * (./merge), and of anything else the newer is kept. Deleting on one side deletes on the other,
 * unless it changed there meanwhile.
 *
 * Either device can start a sync, and both remember what it did. Repeating one is harmless, so one
 * cut short is simply done again.
 */
interface SyncState {
  revs: Record<Key, number>;
  /** Per device, the revisions at which each item last matched. */
  peers: Record<string, { matches: Record<Key, Match>; at: number }>;
  /** Fingerprints of what can't be seen changing: keys ("e:<id>"), and workspaces' files ("w:<place>"). */
  prints: Record<Key, string>;
}

type OldState = { revs?: Record<Key, number>; peers?: Record<string, { local: Record<Key, number>; remote: Record<Key, number>; at: number }> };

const useSync = create<SyncState>()(
  persist(() => ({ revs: {}, peers: {}, prints: {} }) as SyncState, {
    name: 'sync',
    storage: jsonFileStorage,
    version: 2,
    migrate: (persisted, version) => {
      if (version >= 2) return persisted as SyncState;
      const old = (persisted ?? {}) as OldState;
      const matchesOf = (p: { local: Record<Key, number>; remote: Record<Key, number> }) =>
        Object.fromEntries([...new Set([...Object.keys(p.local), ...Object.keys(p.remote)])].map((k): [Key, Match] => [k, [p.local[k] ?? null, p.remote[k] ?? null]]));
      return {
        revs: old.revs ?? {},
        prints: {},
        peers: Object.fromEntries(Object.entries(old.peers ?? {}).map(([id, p]) => [id, { at: p.at, matches: matchesOf(p) }])),
      };
    },
  })
);

/** Each file's hash when it last matched on both, by device and workspace. In its own file, as it can be long. */
type FileBase = Record<string, Record<string, Record<string, string>>>;
const useFileBase = create<{ base: FileBase }>()(persist(() => ({ base: {} as FileBase }), { name: 'sync-files', storage: jsonFileStorage }));

// ---- Revisions --------------------------------------------------------------------------------

let lastRev = 0;
const nextRev = () => (lastRev = Math.max(Date.now(), lastRev + 1));
const revOf = (key: Key): number | undefined => useSync.getState().revs[key];

/** What each item was when it last got a revision. */
const seen = new Map<Key, unknown>();
/** Workspaces whose files may have changed since they were last looked at. */
const dirty = new Set<string>();

let chatVersion = 0;

function setRevs(changes: Record<Key, number | null>) {
  if (!Object.keys(changes).length) return;
  if (Object.keys(changes).some((key) => kindOf(key) === 'c' || kindOf(key) === 'a')) chatVersion++;
  useSync.setState((s) => {
    const revs = { ...s.revs };
    for (const [key, rev] of Object.entries(changes)) {
      if (rev === null) delete revs[key];
      else revs[key] = rev;
    }
    return { revs };
  });
}

function track(kind: string) {
  const { items, held, busy } = SOURCES[kind];
  const changes: Record<Key, number | null> = {};
  const urgent: Key[] = [];
  const now = items();
  for (const [id, value] of Object.entries(now)) {
    const key = `${kind}:${id}`;
    if (seen.get(key) === value) continue;
    if (isQuiet()) {
      seen.set(key, value);
      continue;
    }
    // While a reply streams the chat changes with every word: it gets its revision once it's done.
    if (busy?.(id) || held?.(id)) continue;
    if (kind === 'a' && started) {
      const before = (seen.get(key) as Agent | undefined)?.state.asks ?? [];
      if ((value as Agent).state.asks.some((q) => q.status === 'pending' && !before.some((old) => old.id === q.id))) urgent.push(key);
    }
    seen.set(key, value);
    changes[key] = nextRev();
    if (kind === 'c') dirty.add(workspaceKeyOf(value as Conversation));
  }
  for (const key of seen.keys()) {
    if (kindOf(key) !== kind || idOf(key) in now) continue;
    seen.delete(key);
    changes[key] = null;
    if (kind === 'c') changes[`w:chat:${idOf(key)}`] = null;
    if (kind === 'p') changes[`w:project:${idOf(key)}`] = null;
  }
  setRevs(changes);
  if (urgent.length) syncApprovals(urgent);
}

type Persisted = { persist: { hasHydrated: () => boolean; onFinishHydration: (fn: () => void) => () => void } };
const hydrated = (store: Persisted) =>
  new Promise<void>((resolve) => {
    if (store.persist.hasHydrated()) return resolve();
    const off = store.persist.onFinishHydration(() => {
      off();
      resolve();
    });
  });

let tracking: Promise<void> | undefined;

/** Starts keeping revisions. They're saved, so what went missing while the app was closed counts as deleted. */
const startTracking = () => (tracking ??= beginTracking());

async function beginTracking() {
  const stores = [...new Set(Object.values(SOURCES).flatMap((s) => (s.store ? [s.store] : [])))];
  await Promise.all([...stores, useSync, useFileBase].map(hydrated));
  await Promise.all([devicesReady(), endpointHeaderSecrets.ready(), pluginSecretsReady()]);
  const { revs } = useSync.getState();
  lastRev = Math.max(lastRev, ...Object.values(revs));
  // Before the items are looked over, so entries it already has aren't taken for deleted.
  keepUsageLedger();
  const changes: Record<Key, number | null> = {};
  const present = new Set<Key>();
  for (const [kind, { items, held, changedAt, store }] of Object.entries(SOURCES)) {
    for (const [id, value] of Object.entries(items())) {
      const key = `${kind}:${id}`;
      present.add(key);
      if (held?.(id)) continue;
      seen.set(key, value);
      // From before it synced: as old as it says it is, so it doesn't win over a newer one.
      if (revs[key] === undefined) changes[key] = changedAt?.(id) ?? 1;
    }
    store?.subscribe(() => track(kind));
  }
  // A project's folder decides whether its chats and memories sync.
  useProjects.subscribe(() => {
    track('m');
    track('c');
  });
  for (const key of Object.keys(revs)) if (sourceOf(key)?.store && !present.has(key)) changes[key] = null;
  setRevs(changes);
}

let filesVersion = -1;

function scanWorkspaces() {
  filesVersion = workspaceFilesVersion();
  for (const ws of allWorkspaces()) dirty.add(ws.key);
  // A removed directory no longer appears in allWorkspaces.
  for (const [key, print] of Object.entries(useSync.getState().prints)) {
    if (print && kindOf(key) === 'w') dirty.add(idOf(key));
  }
}

/** Finish one folder without rescanning every workspace and secret after each transfer. */
function refreshWorkspace(place: string, print: string) {
  const key = `w:${place}`;
  if (!syncsPlace(place)) return null;
  if ((useSync.getState().prints[key] ?? '') !== print) {
    setRevs({ [key]: nextRev() });
    useSync.setState((s) => ({ prints: { ...s.prints, [key]: print } }));
  }
  return revOf(key) ?? null;
}

type Finished = { rev: number | null; hash: string };
/** A workspace's file list hashed for comparison: the same list must read the same on every device. */
const fileHash = (files: Record<string, string>) => sha256HexText(canonical(files));

async function finishWorkspace(place: string, skipped: string[] = []): Promise<Finished> {
  if (!syncsPlace(place)) throw new Error('Workspace no longer syncs.');
  const before = await signature(place);
  const { files } = await listing(place);
  if (before !== await signature(place)) throw new Error('Workspace changed during verification.');
  const excluded = new Set(skipped);
  const included = files.filter((f) => !excluded.has(f.path));
  return { rev: refreshWorkspace(place, before), hash: await fileHash(Object.fromEntries(included.map((f) => [f.path, f.hash]))) };
}

/** Looks at what changes unseen: keys in the keychain, and files. */
async function lookAround(id: string) {
  publishUsage();
  const changes: Record<Key, number | null> = {};
  const found: Record<Key, string> = {};
  const print = (key: Key) => useSync.getState().prints[key];
  for (const [kind, { items, secret }] of Object.entries(SOURCES)) {
    if (!secret) continue;
    for (const id of Object.keys(items())) {
      const key = `${kind}:${id}`;
      const value = await secret(id);
      if (value === undefined) continue;
      found[key] = fingerprint(value);
      if (print(key) !== undefined && print(key) !== found[key]) changes[key] = nextRev();
    }
  }
  for (const id of searchKeyIds) {
    const key = `k:${id}`;
    found[key] = fingerprint(await apiKeys.get(searchKeyId(id as SearchProvider)));
    if ((print(key) ?? '') !== found[key]) changes[key] = !found[key] ? null : print(key) === undefined ? 1 : nextRev();
  }
  if (workspaceFilesVersion() !== filesVersion) scanWorkspaces();
  for (const place of [...dirty]) {
    dirty.delete(place);
    if (!syncsPlace(place)) continue;
    const key = `w:${place}`;
    // Most scans are very short. Show the slow ones without flashing every folder.
    const timer = setTimeout(() => beginFiles(id, place, 'checking'), 150);
    try {
      found[key] = await signature(place);
    } finally {
      clearTimeout(timer);
      if (useSyncStatus.getState().devices[id]?.work?.place === place) endFiles(id);
    }
    if ((print(key) ?? '') !== found[key]) changes[key] = nextRev();
    // Between folders, so many of them don't hold up the app.
    await new Promise((r) => setTimeout(r, 0));
  }
  setRevs(changes);
  if (Object.entries(found).some(([k, v]) => print(k) !== v)) useSync.setState((s) => ({ prints: { ...s.prints, ...found } }));
}

function manifest(): Manifest {
  const out: Manifest = { chatVersion, now: Date.now(), items: {}, busy: [], held: [], choices: {} };
  for (const [key, rev] of Object.entries(useSync.getState().revs)) {
    if (kindOf(key) === 'w' ? syncsPlace(idOf(key)) : !sourceOf(key)?.held?.(idOf(key))) out.items[key] = rev;
  }
  for (const [kind, { items, held, busy }] of Object.entries(SOURCES)) {
    if (!held && !busy) continue;
    const files = kind === 'c' ? 'w:chat:' : kind === 'p' ? 'w:project:' : null;
    for (const id of Object.keys(items())) {
      const list = held?.(id) ? out.held : busy?.(id) ? out.busy : null;
      list?.push(`${kind}:${id}`, ...(files ? [`${files}${id}`] : []));
    }
  }
  for (const c of Object.values(useChats.getState().conversations)) if (c.sync) out.choices[c.id] = c.sync;
  return out;
}

const setChoice = (id: string, choice: { off: boolean; at: number }) => {
  if (useChats.getState().conversations[id]) useChats.getState().setSync(id, choice);
};

/** Takes over whether chats sync, where the other device's user said so last. */
function takeChoices(choices: Manifest['choices'] = {}) {
  for (const [id, choice] of Object.entries(choices)) {
    if ((useChats.getState().conversations[id]?.sync?.at ?? 0) < choice.at) setChoice(id, choice);
  }
}

/** Stops or starts syncing one chat, on every paired device. Starting again joins what each has by then. */
export const setChatSync = engineSync('setChatSync', (id: string, on: boolean) => {
  setChoice(id, { off: !on, at: Date.now() });
  soon(500);
});

// ---- Single items ------------------------------------------------------------------------------

const savePrint = (key: Key, secret: string | null) => useSync.setState((s) => ({ prints: { ...s.prints, [key]: fingerprint(secret) } }));

/** Puts one item in place. Its revision here, or null when what's here now isn't quite it, so the two are still to be compared. */
async function put(key: Key, value: unknown): Promise<number | null> {
  const source = sourceOf(key);
  if (!source) return null;
  const id = idOf(key);
  await source.write(id, value);
  if (!source.store) {
    setRevs({ [key]: nextRev() });
    savePrint(key, value as string);
  }
  const secret = await source.secret?.(id);
  if (secret !== undefined) savePrint(key, secret);
  // An endpoint may have been made one with another that's the same (see ./sources).
  if (kindOf(key) === 'e' && id in source.items() && canonical(await source.read(id)) !== canonical(value)) return null;
  return revOf(key) ?? null;
}

async function drop(key: Key) {
  const source = sourceOf(key);
  if (!source) return;
  await source.remove(idOf(key));
  if (!source.store) {
    setRevs({ [key]: null });
    savePrint(key, null);
  }
}

const isBusy = (source: Source | undefined, id: string) => !!source?.busy && id in source.items() && source.busy(id);

/** Whether an item can be replaced: it's still as it was when the sync compared it, and nothing is writing in it. */
const untouched = (key: Key, rev: number | null | undefined) => (revOf(key) ?? null) === (rev ?? null) && !isBusy(sourceOf(key), idOf(key));

const notHere = (files: string[]) => [...new Set(files)].filter((f) => !attachmentExists(f));

/** Attachments a chat has that aren't stored here. */
export const missingFiles = (c: Conversation) => notHere(imagesOf(allMessages(c)));

/** Brings a chat's attachments here, as far as the other device has them. */
export const pullAttachments = (call: Call, c: Conversation, onError = onlyThisOne) => pullFiles(call, missingFiles(c), onError);

async function pullFiles(call: Call, files: string[], onError: (e: unknown) => void) {
  for (const file of files) await pullFile(call, ATTACHMENTS, file).catch(onError);
}

/** The attachments an item uses: a chat's, or the images on a board's tasks. */
function filesOf(key: Key, value: unknown): string[] {
  if (!value) return [];
  if (kindOf(key) === 'c') return imagesOf(allMessages(value as Conversation));
  return kindOf(key) === 'n' ? boardFiles(value as Board) : [];
}
const missingOf = (key: Key, value: unknown) => notHere(filesOf(key, value));

/** The item as it is here, where it can have attachments. */
const withFiles = (key: Key): unknown =>
  kindOf(key) === 'c' ? useChats.getState().conversations[idOf(key)] : kindOf(key) === 'n' ? useBoards.getState().boards[idOf(key)] : undefined;

export async function pushAttachments(call: Call, files: string[], onError = onlyThisOne) {
  for (const file of files) if (attachmentExists(file)) await pushFile(call, ATTACHMENTS, file).catch(onError);
}

/** For something a sync can go on without, unless it failed because the device is gone. */
function onlyThisOne(e: unknown) {
  if (e instanceof Yielded || (e instanceof DeviceError && !e.status)) throw e;
  console.warn('Left out of this sync:', e);
}

function remember(deviceId: string, updates: Record<Key, Match | null>, files: Record<string, Record<string, string>>) {
  useSync.setState((s) => {
    const matches = { ...s.peers[deviceId]?.matches };
    for (const [key, match] of Object.entries(updates)) {
      if (match) matches[key] = match;
      else delete matches[key];
    }
    return { peers: { ...s.peers, [deviceId]: { matches, at: Date.now() } } };
  });
  if (Object.keys(files).length) useFileBase.setState(({ base }) => ({ base: { ...base, [deviceId]: { ...base[deviceId], ...files } } }));
}

// ---- What shows of it --------------------------------------------------------------------------

export type SyncStatus = {
  running: boolean;
  /** Set once there's something to move, so a sync that finds nothing doesn't flicker on screen. */
  moving: boolean;
  at?: number;
  error?: string;
  /** A batch can interrupt a file transfer without replacing its indicator. */
  batch?: Key[];
  work?: { place: string; phase: 'checking' | 'transferring' | 'verifying'; chats?: string[]; checked?: number; count?: number };
  progress?: { bytes: number; size: number; speed: number; remaining?: number; total?: number };
};

type Status = { devices: Record<string, SyncStatus> };
export const useSyncStatus = create<Status>()(() => ({ devices: {} }));
mirror('sync-status', useSyncStatus);

function setStatus(id: string, patch: Partial<SyncStatus>) {
  if (patch.running === false) patch = { ...patch, work: undefined, batch: undefined, progress: undefined };
  useSyncStatus.setState((s) => ({ devices: { ...s.devices, [id]: { ...(s.devices[id] ?? { running: false, moving: false }), ...patch } } }));
}

type Phase = NonNullable<SyncStatus['work']>['phase'];
function beginFiles(id: string, place: string, phase: Phase, chats?: string[]) {
  const work = useSyncStatus.getState().devices[id]?.work;
  if (work?.place === place && work.phase === phase && work.chats?.join() === chats?.join()) return;
  setStatus(id, { work: { place, phase, chats }, progress: undefined });
}

function checkingFiles(id: string, place: string) {
  return (checked: number, count: number) => {
    const work = useSyncStatus.getState().devices[id]?.work;
    if (work?.place === place && work.phase === 'checking') setStatus(id, { work: { ...work, checked, count } });
  };
}

const endFiles = (id: string) => setStatus(id, { work: undefined, progress: undefined });

// Optional hints ride along on existing requests so older peers can still sync.
function fileActivity(id: string, method: string, body: unknown) {
  const { place, chats } = body as { place: string; chats?: string[] };
  if (typeof place !== 'string') return;
  const owners = Array.isArray(chats) ? chats.filter((c) => typeof c === 'string').slice(0, BATCH) : undefined;
  const phase = method === 'files.list' ? 'checking' : method === 'files.done' ? 'verifying' : 'transferring';
  beginFiles(id, place, phase, owners);
}

// Both ends see the same offsets. Measure only bytes transferred since this run began.
const meters = new Map<string, { start: number; bytes: number; shown: number }>();

function measure(id: string, method: string, body: unknown, reply: unknown, start: number) {
  if (!reply || (method !== 'files.get' && method !== 'files.put')) return;
  const { offset, size, remaining, total: count } = body as { offset: number; size?: number; remaining?: number; total?: number };
  const result = reply as { have?: number; size?: number; base64?: string };
  const total = size ?? result.size ?? 0;
  const bytes = result.have ?? Math.min(total, offset + Math.floor((result.base64?.length ?? 0) * 3 / 4));
  const meter = meters.get(id) ?? { start, bytes: 0, shown: 0 };
  meters.set(id, meter);
  meter.bytes += Math.max(0, bytes - offset);
  const now = Date.now();
  if (now - meter.shown < 250 && useSyncStatus.getState().devices[id]?.progress) return;
  meter.shown = now;
  const speed = Math.round(meter.bytes * 1000 / Math.max(1, now - meter.start));
  setStatus(id, { progress: { bytes, size: total, speed, remaining, total: count } });
}

/** Track item batches independently for each peer, including the answering side. */
async function showing<T>(id: string, keys: Key[], run: () => Promise<T>): Promise<T> {
  const batch = keys.filter((k) => kindOf(k) === 'c' || kindOf(k) === 'p');
  if (!batch.length) return run();
  setStatus(id, { batch });
  try {
    return await run();
  } finally {
    if (useSyncStatus.getState().devices[id]?.batch === batch) setStatus(id, { batch: undefined });
  }
}

/** Whether anything is being synced, for the icon over the chat list. */
export const useSyncing = () => useSyncStatus((s) => Object.values(s.devices).some((d) => d.running && d.moving));

// ---- Starting a sync -------------------------------------------------------------------------

const BATCH = 8;
const batches = <T,>(list: T[]) => Array.from({ length: Math.ceil(list.length / BATCH) }, (_, i) => list.slice(i * BATCH, (i + 1) * BATCH));

type Run = { done: Promise<void>; followUp?: Promise<void>; rescan?: boolean; stop: boolean };
const running = new Map<string, Run>();
/** Peers with an active request or awaiting the next request in their sync. */
const answering = new Set<string>();
const ANSWERING_MS = 20_000;
const isAnswering = (id: string) => answering.has(id);

/** Ends a sync the other device is doing instead. */
class Yielded extends Error {
  constructor() {
    super('The other device is syncing with this one already.');
  }
}

/** Syncs with one device: everything, or only the items given. One at a time per device. */
export const syncWith = engineAsync('syncWith', async (id: string, only?: Key[], fresh = false): Promise<void> => {
  for (let now = running.get(id); now; now = running.get(id)) {
    // The current manifest may predate this request. Share one fresh pass between callers.
    if (!only) {
      if (fresh) now.rescan = true;
      return (now.followUp ??= now.done.catch(() => {}).then(() => syncWith(id, undefined, now.rescan)));
    }
    await now.done.catch(() => {});
  }
  const device = useDevices.getState().devices.find((d) => d.id === id);
  if (!device) return;
  const run: Run = { done: Promise.resolve(), stop: false };
  running.set(id, run);
  run.done = doSync(device, run, fresh, only).finally(() => running.delete(id));
  return run.done;
});

type Got = { items: Record<Key, unknown>; revs: Record<Key, number>; missing?: string[] };
type PutBody = { items: Record<Key, unknown>; expect: Record<Key, number | null>; deleted: Key[] };
type PutReply = { revs: Record<Key, number | null>; gone: Key[]; missing: string[] };
type Outgoing = { key: Key; expect: number | null; merged?: { value: unknown; rev: number }; gone?: boolean };

async function doSync(device: PairedDevice, run: Run, fresh: boolean, only?: Key[]) {
  const updates: Record<Key, Match | null> = {};
  const files: Record<string, Record<string, string>> = {};
  let failures = 0;
  const incomplete = new Set<Key>();
  const failed = (keys: Key[]) => (error: unknown) => {
    onlyThisOne(error);
    failures++;
    for (const key of keys) incomplete.add(key);
  };
  const client = new RemoteDevice(device);
  const call: Call = async <T,>(method: string, body: unknown) => {
    if (run.stop) throw new Yielded();
    if (method.startsWith('files.')) fileActivity(device.id, method, body);
    const start = Date.now();
    const reply = await client.app<T>(method, body);
    measure(device.id, method, body, reply, start);
    return reply;
  };

  // Deliver message text before copying attachments. A disconnect must leave queued chats eligible.
  const attachments: { keys: Key[]; send: (transfer: Call) => Promise<void> }[] = [];
  function queuePush(keys: Key[], missing: string[]) {
    const holders = keys.filter((key) => kindOf(key) === 'c' || kindOf(key) === 'n');
    // A batch can include unrelated chats. Attribute each attachment only to its owners.
    const owners = new Map<string, Key[]>();
    for (const key of holders) {
      for (const file of new Set(filesOf(key, withFiles(key)))) {
        owners.set(file, [...(owners.get(file) ?? []), key]);
      }
    }
    for (const file of new Set(missing)) {
      const keys = owners.get(file) ?? [];
      attachments.push({ keys, send: (transfer) => pushAttachments(transfer, [file], failed(keys.length ? keys : holders)) });
    }
  }

  let localChats = chatVersion;
  let remoteChats: number | undefined;
  async function exchangeItems(itemsOnly = false) {
    const there = await call<Manifest | { waiting: true }>('sync.manifest', { choices: manifest().choices, itemsOnly, fresh: fresh && !itemsOnly });
    if ('waiting' in there) throw new Yielded();
    takeChoices(there.choices);
    const here = manifest();
    localChats = chatVersion;
    remoteChats = there.chatVersion;
    const matches = { ...useSync.getState().peers[device.id]?.matches };
    for (const [key, match] of Object.entries(updates)) {
      if (match) matches[key] = match;
      else delete matches[key];
    }
    // A manual sync also repairs workspaces marked as matched by older builds.
    if (fresh) for (const key of Object.keys(matches)) if (kindOf(key) === 'w') delete matches[key];
    const plan = planSync(here, there, matches);
    const wanted = only && new Set(only);
    const pick = (keys: Key[], isFile = false) => keys.filter((k) => (!wanted || wanted.has(k)) && (kindOf(k) === 'w') === isFile);
    for (const key of plan.forget) if ((!wanted || wanted.has(key)) && (!itemsOnly || kindOf(key) !== 'w')) updates[key] = null;

    const both = new Set(pick(plan.both));
    const incoming = inOrder([...pick(plan.pull), ...both]);
    const outgoing: Outgoing[] = pick(plan.push).map((key) => ({ key, expect: there.items[key] ?? null }));
    const deleteHere = pick(plan.deleteHere);
    const deleteThere = pick(plan.deleteThere);
    const places = itemsOnly ? [] : [...plan.pull, ...plan.push, ...plan.both].filter((k) => pick([k], true).length);
    if (incoming.length || outgoing.length || deleteHere.length || deleteThere.length || places.length) setStatus(device.id, { moving: true });

    for (const keys of batches(incoming)) {
      await showing(device.id, keys, async () => {
        const got = await call<Got>('sync.get', { keys });
        // A prior push may have delivered the chat but failed on its attachments.
        if (got.missing?.length) queuePush(keys, got.missing);
        for (const key of keys) {
          const theirs = got.items[key];
          if (theirs === undefined) continue;
          if (missingOf(key, theirs).length) {
            // Looked up again when its turn comes: another item may have brought them.
            attachments.push({ keys: [key], send: (transfer) => pullFiles(transfer, missingOf(key, theirs), failed([key])) });
          }
          // Changed here while it was coming: the next sync compares it again.
          if (!untouched(key, here.items[key])) continue;
          const source = sourceOf(key);
          if (!source) continue;
          if (!both.has(key)) {
            const rev = await put(key, theirs);
            if (rev !== null) updates[key] = [rev, got.revs[key]];
            continue;
          }
          const ours = await source.read(idOf(key));
          const newer = newerHere(key, here, there) ? 'here' : 'there';
          const joined = source.merge ? source.merge(ours, theirs, newer) : newer === 'here' ? ours : theirs;
          // Each side of the join is serialized once: these are the biggest items sync moves.
          const joinedCan = canonical(joined);
          const rev = joinedCan === canonical(ours) ? (revOf(key) ?? null) : await put(key, joined);
          if (rev === null) continue;
          if (joinedCan !== canonical(theirs)) outgoing.push({ key, merged: { value: joined, rev }, expect: got.revs[key] });
          else updates[key] = [rev, got.revs[key]];
        }
      });
    }
    for (const key of deleteHere) {
      if (!untouched(key, here.items[key])) continue;
      await drop(key);
      updates[key] = null;
    }

    const order = inOrder(outgoing.map((o) => o.key));
    const queue: Outgoing[] = [
      ...order.map((key) => outgoing.find((o) => o.key === key)!),
      ...deleteThere.map((key) => ({ key, expect: there.items[key], gone: true })),
    ];
    for (const batch of batches(queue)) {
      const keys = batch.map((o) => o.key);
      await showing(device.id, keys, async () => {
        const body: PutBody = { items: {}, expect: {}, deleted: [] };
        const sent: Record<Key, number> = {};
        for (const { key, expect, merged, gone } of batch) {
          if (!untouched(key, merged ? merged.rev : here.items[key])) continue;
          body.expect[key] = expect;
          const rev = revOf(key);
          if (gone) body.deleted.push(key);
          else if (rev !== undefined) {
            body.items[key] = merged ? merged.value : await sourceOf(key)!.read(idOf(key));
            sent[key] = rev;
          }
        }
        const r = await call<PutReply>('sync.put', body);
        if (r.missing.length) queuePush(keys, r.missing);
        for (const [key, rev] of Object.entries(r.revs)) if (rev !== null && sent[key]) updates[key] = [sent[key], rev];
        for (const key of r.gone) updates[key] = null;
      });
    }

    return places;
  }

  meters.delete(device.id);
  setStatus(device.id, { running: true, moving: false, progress: undefined });
  try {
    await startTracking();
    await joinSameEndpoints();
    if (fresh) scanWorkspaces();
    const agentOnly = !!only?.length && only.every((key) => kindOf(key) === 'a');
    if (!agentOnly) await lookAround(device.id);
    const places = await exchangeItems(agentOnly);
    // Keep a single writer per peer, but let new messages through between file chunks.
    let checked = Date.now();
    const transfer: Call = async <T,>(method: string, body: unknown) => {
      const result = await call<T>(method, body);
      const version = (result as { chatVersion?: number } | null)?.chatVersion;
      const changed = localChats !== chatVersion || (version !== undefined && version !== remoteChats);
      // Older peers have no change counter, so poll their manifest occasionally.
      if (!only && (changed || (remoteChats === undefined && Date.now() - checked >= 2000))) {
        await exchangeItems(true);
        checked = Date.now();
      }
      return result;
    };
    async function drainAttachments() {
      while (attachments.length) {
        const { keys, send } = attachments[0];
        const chats = keys.filter((key) => kindOf(key) === 'c').map(idOf);
        beginFiles(device.id, ATTACHMENTS, 'transferring', chats);
        await send((method, body) => transfer(method, { ...(body as object), chats }));
        attachments.shift();
      }
      if (useSyncStatus.getState().devices[device.id]?.work?.place === ATTACHMENTS) endFiles(device.id);
    }
    await drainAttachments();
    for (const key of places) {
      const place = idOf(key);
      if (!syncsPlace(place)) continue;
      beginFiles(device.id, place, 'checking');
      try {
        const base = useFileBase.getState().base[device.id]?.[place] ?? {};
        const { next, skipped } = await syncWorkspace(transfer, place, base, device.name, failed([key]), fresh, checkingFiles(device.id, place));
        files[place] = next;
        if (incomplete.has(key)) {
          await drainAttachments();
          continue;
        }
        beginFiles(device.id, place, 'verifying');
        const remote = await call<Finished>('files.done', { place, skipped });
        const local = await finishWorkspace(place, skipped);
        if (local.hash !== (await fileHash(next)) || (remote.hash !== undefined && remote.hash !== local.hash)) {
          throw new Error('Workspace changed during sync.');
        }
        updates[key] = [local.rev, remote.rev];
      } catch (error) {
        failed([key])(error);
      } finally {
        endFiles(device.id);
      }
      await drainAttachments();
    }

    for (const key of incomplete) updates[key] = null;
    const error = failures ? `Sync incomplete. ${failures} file ${failures === 1 ? 'transfer' : 'transfers'} failed.` : undefined;
    remember(device.id, updates, files);
    const mirrored = Object.fromEntries(Object.entries(updates).map(([key, m]) => [key, m && [m[1], m[0]]]));
    await call('sync.commit', { updates: mirrored, files, error });
    if (error) throw new Error(error);
    if (!only) clearRetry(device.id);
    setStatus(device.id, { running: false, moving: false, at: Date.now(), error: undefined });
  } catch (e) {
    for (const pending of attachments) for (const key of pending.keys) incomplete.add(key);
    // What was done is done; the other device finds it already in step next time.
    for (const key of incomplete) updates[key] = null;
    remember(device.id, updates, files);
    if (e instanceof Yielded) {
      if (!isAnswering(device.id)) setStatus(device.id, { running: false, moving: false });
      // It may have looked before what this sync was for changed.
      soon(ANSWERING_MS / 4);
      if (only) throw e;
      return;
    }
    if (!only) retryLater(device.id);
    setStatus(device.id, { running: false, moving: false, error: e instanceof Error ? e.message : String(e) });
    throw e;
  } finally {
    meters.delete(device.id);
  }
}

// ---- Answering one -----------------------------------------------------------------------------

const quietTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Notes that a device is in the middle of a sync with this one, for the icon. */
function answerTo(id: string, moving: boolean) {
  answering.add(id);
  const { running: on, moving: was } = useSyncStatus.getState().devices[id] ?? {};
  if (!on || (moving && !was)) setStatus(id, { running: true, moving: moving || (!!on && !!was), progress: undefined });
  clearTimeout(quietTimers.get(id));
  quietTimers.set(
    id,
    noHold(setTimeout(() => endAnswering(id), ANSWERING_MS))
  );
}

function endAnswering(id: string, patch: Partial<SyncStatus> = {}) {
  clearTimeout(quietTimers.get(id));
  quietTimers.delete(id);
  answering.delete(id);
  const keys = pendingApprovals.get(id);
  if (keys) {
    pendingApprovals.delete(id);
    noHold(setTimeout(() => syncApprovals(keys, id), 50));
  }
  meters.delete(id);
  if (!running.has(id)) setStatus(id, { running: false, moving: false, ...patch });
}

type From = { id: string };
// Don't time out while the local device is still hashing a large folder.
async function answeringRequest<T>(id: string, moving: boolean, run: () => T) {
  answerTo(id, moving);
  clearTimeout(quietTimers.get(id));
  try {
    return await run();
  } finally {
    if (answering.has(id)) answerTo(id, moving);
  }
}

const moved = <B, R>(fn: (body: B, id: string) => R) => (body: B, from: From) =>
  answeringRequest(from.id, true, () => fn(body, from.id));

export const syncHandlers = {
  'sync.manifest': async ({ choices, itemsOnly, fresh }: { choices?: Manifest['choices']; itemsOnly?: boolean; fresh?: boolean }, from: From): Promise<Manifest | { waiting: true }> => {
    await startTracking();
    const own = running.get(from.id);
    // Both started at once: the device with the lower id does it.
    if (own && !own.stop && selfDeviceId() < from.id) return { waiting: true };
    if (own) own.stop = true;
    return answeringRequest(from.id, false, async () => {
      takeChoices(choices);
      await joinSameEndpoints();
      if (fresh) scanWorkspaces();
      if (!itemsOnly) await lookAround(from.id);
      return manifest();
    });
  },
  'sync.get': moved(({ keys }: { keys: Key[] }, id) => showing(id, keys, async (): Promise<Got> => {
    const missing: string[] = [];
    const out: Got = { items: {}, revs: {}, missing };
    for (const key of keys) {
      const rev = revOf(key);
      const source = sourceOf(key);
      if (rev === undefined || !source || source.held?.(idOf(key))) continue;
      out.items[key] = await source.read(idOf(key));
      missing.push(...missingOf(key, out.items[key]));
      out.revs[key] = rev;
    }
    return out;
  })),
  'sync.put': moved(({ items, expect, deleted }: PutBody, id) => showing(id, [...Object.keys(items), ...deleted], async (): Promise<PutReply> => {
    const out: PutReply = { revs: {}, gone: [], missing: [] };
    for (const key of inOrder(Object.keys(items))) {
      // Changed here since it was compared: left for the next sync.
      out.revs[key] = untouched(key, expect[key]) ? await put(key, items[key]) : null;
      out.missing.push(...missingOf(key, items[key]));
    }
    for (const key of deleted) {
      if (revOf(key) !== undefined) {
        if (!untouched(key, expect[key])) continue;
        await drop(key);
      }
      out.gone.push(key);
    }
    return out;
  })),
  'files.done': moved(async ({ place, skipped }: { place: string; skipped?: string[] }, id) => {
    beginFiles(id, place, 'verifying');
    try {
      return await finishWorkspace(place, skipped);
    } finally {
      endFiles(id);
    }
  }),
  'sync.commit': ({ updates, files, error }: { updates: Record<Key, Match | null>; files: Record<string, Record<string, string>>; error?: string }, from: From) => {
    remember(from.id, updates, files);
    endAnswering(from.id, error ? { error } : { at: Date.now(), error: undefined });
    return {};
  },
  ...Object.fromEntries(Object.entries(fileHandlers).map(([name, fn]) => [name, moved(async (body: { place: string }, id) => {
    fileActivity(id, name, body);
    const start = Date.now();
    const handler = fn as (body: unknown, checking: ReturnType<typeof checkingFiles>) => unknown;
    const result = await handler(body, checkingFiles(id, body.place));
    measure(id, name, body, result, start);
    return result && typeof result === 'object' ? { ...result, chatVersion } : result;
  })])),
};

// ---- On its own --------------------------------------------------------------------------------

/** Syncs with every device that can be reached, looking through all files for changes first. */
export const syncNow = engineAsync('syncNow', async (): Promise<void> => {
  await startTracking();
  await checkAll();
  const there = useDevices.getState().devices.filter((d) => isOnline(d.id) && d.platform !== 'server');
  const results = await Promise.allSettled(there.map((d) => syncWith(d.id, undefined, true)));
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
});

const retries = new Map<string, { delay: number; timer: ReturnType<typeof setTimeout> }>();

function clearRetry(id: string) {
  clearTimeout(retries.get(id)?.timer);
  retries.delete(id);
}

const awake = () => isDesktop() || AppState.currentState !== 'background' || useDevices.getState().stayReachable;

function retryLater(id: string) {
  if (!started || !useDevices.getState().autoSync) return;
  const delay = Math.min((retries.get(id)?.delay ?? 2500) * 2, EVERY_MS);
  clearRetry(id);
  const timer = noHold(
    setTimeout(() => {
      if (!awake() || !useDevices.getState().autoSync || !isOnline(id) || running.has(id)) return;
      if (isAnswering(id)) soon(ANSWERING_MS / 4);
      else void syncWith(id).catch(() => {});
    }, delay)
  );
  retries.set(id, { delay, timer });
}

// Bypass the settling timer and workspace scans. Keep the normal sync as fallback.
const pendingApprovals = new Map<string, Key[]>();
function syncApprovals(keys: Key[], peer?: string) {
  const { autoSync, devices } = useDevices.getState();
  if (!autoSync || !awake()) return;
  for (const d of devices) {
    if ((peer && d.id !== peer) || !isOnline(d.id) || d.platform === 'server') continue;
    if (isAnswering(d.id)) pendingApprovals.set(d.id, keys);
    else void syncWith(d.id, keys).catch(() => {});
  }
}

function syncReachable() {
  const { autoSync, devices } = useDevices.getState();
  if (!autoSync) return;
  for (const d of devices) {
    // A computer that runs only the host has no app to sync with.
    if (!isOnline(d.id) || d.platform === 'server') continue;
    // That device's sync may have looked before the last change here: look again after it.
    if (isAnswering(d.id)) soon(ANSWERING_MS / 4);
    else void syncWith(d.id).catch(() => {});
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
let due = 0;

/** Syncs in a moment. A sync that's due sooner is enough, unless `again` pushes it back. */
function soon(ms: number, again = false) {
  const at = Date.now() + ms;
  if (timer && due <= at && !again) return;
  clearTimeout(timer);
  due = at;
  timer = noHold(
    setTimeout(() => {
      timer = undefined;
      if (awake()) syncReachable();
    }, ms)
  );
}

const SETTLE_MS = 1000;
const EVERY_MS = 5 * 60 * 1000;
let started = false;

/** Syncs whenever there's reason to: a change here, a device that can be reached again, and now and then. */
export function startSync() {
  if (started) return;
  started = true;
  AppState.addEventListener('change', (state) => {
    // Desktop keeps syncing while hidden. Alt-Tab isn't a wake from suspension.
    if (!isDesktop() && state === 'active' && useDevices.getState().autoSync) soon(0);
  });
  onWorkspaceFilesChanged(() => {
    if (useDevices.getState().devices.length) soon(SETTLE_MS, true);
  });
  onReached((d) => {
    if (useDevices.getState().autoSync && d.platform !== 'server') void syncWith(d.id).catch(() => {});
  });
  useDevices.subscribe((s, prev) => {
    if (s.autoSync && !prev.autoSync) soon(0);
    if (!s.autoSync) for (const id of retries.keys()) clearRetry(id);
    const gone = prev.devices.filter((d) => !s.devices.some((x) => x.id === d.id)).map((d) => d.id);
    if (!gone.length) return;
    for (const id of gone) clearRetry(id);
    const without = <T,>(all: Record<string, T>) => Object.fromEntries(Object.entries(all).filter(([id]) => !gone.includes(id)));
    useSync.setState((x) => ({ peers: without(x.peers) }));
    useFileBase.setState((x) => ({ base: without(x.base) }));
    useSyncStatus.setState((x) => ({ devices: without(x.devices) }));
  });
  void startTracking().then(() => {
    soon(0);
    // Once things settle: the end of a reply changes its chat a few times over.
    useSync.subscribe((s, prev) => {
      if (s.revs !== prev.revs && useDevices.getState().devices.length) soon(SETTLE_MS, true);
    });
  });
  noHold(setInterval(() => soon(0), EVERY_MS));
}
