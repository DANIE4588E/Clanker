import type { StoreApi } from 'zustand';
import { isWebClient } from '@/platform/desktop';
import { callSync, currentCaller, engineAsync, engineSync, handle, isEngine, onMessage, setBeforeReply, setResync, toClients } from '@/platform/link';
import { diff, patched, type Step } from './patch';

/**
 * Keeps the web version's stores the same as the desktop app's (platform/link has the roles).
 *
 * A store passed to `mirror` right after it's created becomes one state seen from every page:
 * - In the desktop app's page it works as ever, and what changes in it is sent to the web version's
 *   pages, at most every few frames.
 * - In the web version it starts as a copy of the desktop app's, and follows it. Its actions are run
 *   by the desktop app's page, so there's one writer, and one copy saved to disk; the change is back
 *   by the time the action returns.
 * - On a phone nothing happens to it.
 */

type State = Record<string, any>;
type Store = Pick<StoreApi<any>, 'getState' | 'setState' | 'subscribe'>;

type Options = {
  /** Fields each page has its own of. A page of the web version starts from the desktop app's. */
  own?: readonly string[];
  /** Actions each page runs itself: those on `own` fields, and ones that only read. */
  ownActions?: readonly string[];
  /** Actions that return a promise the caller waits on. */
  async?: readonly string[];
  /** After a change from the desktop app: fields of the page's own to change along with it. */
  settle?: (state: any) => State | null;
  /** How the state is sent, where it isn't as it is (the chats, see store/chats). */
  wire?: Wire;
};

/** Another way to send a store: what stands for its state in JSON, and how to change by steps. */
export type Wire = {
  /** Called once with the store. */
  attach?: (store: Store) => void;
  /** For a page that just opened. */
  full: (state: any) => unknown;
  /** What to send for a change between two states; empty for nothing. */
  steps: (from: any, to: any) => Step[];
  /** The state a page starts from. */
  open: (state: any, full: any) => any;
  apply: (state: any, steps: Step[], rev: number) => any;
};

// Streamed replies change the store some 25 times a second; this keeps up without doubling it.
const SEND_MS = 30;

type Entry = { store: Store; options: Options; sent?: State; set: Store['setState'] };
const mirrored = new Map<string, Entry>();

/** The part of a store's state that's the same everywhere: its data, without its actions. */
function dataOf(state: State, own: readonly string[] = []) {
  const out: State = {};
  for (const key of Object.keys(state)) if (typeof state[key] !== 'function' && !own.includes(key)) out[key] = state[key];
  return out;
}

// ---- The desktop app's page -------------------------------------------------------------------

const clients = new Set<string>();
const dirty = new Set<string>();
/** Counts what's been sent, so a page can tell whether something it fetched is newer. */
let rev = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

export const revision = () => rev;

/** Sends what changed since the last time, now. */
export function sendChanges() {
  clearTimeout(timer);
  timer = undefined;
  if (!dirty.size) return;
  const changes: Record<string, Step[]> = {};
  for (const name of dirty) {
    const entry = mirrored.get(name)!;
    const state = entry.store.getState();
    const { wire, own } = entry.options;
    const now = wire ? state : dataOf(state, own);
    const steps = wire ? wire.steps(entry.sent, now) : diff(entry.sent, now);
    entry.sent = now;
    if (steps.length) changes[name] = steps;
  }
  dirty.clear();
  if (Object.keys(changes).length) toClients({ t: 'changes', rev: ++rev, changes });
}

function changed(name: string) {
  if (!clients.size) return;
  dirty.add(name);
  timer ??= setTimeout(sendChanges, SEND_MS);
}

/** Everything, for a page that just opened (or lost its place). */
function snapshot() {
  sendChanges();
  clients.add(currentCaller());
  const stores: Record<string, unknown> = {};
  for (const [name, entry] of mirrored) {
    const state = entry.store.getState();
    const { wire, own } = entry.options;
    entry.sent = wire ? state : dataOf(state, own);
    stores[name] = wire ? wire.full(state) : dataOf(state);
  }
  return { rev, stores };
}

const leaving = new Set<(client: string) => void>();
/** Runs `fn` when a page of the web version is gone; every one is when the link restarts. */
export const onClientGone = (fn: (client: string) => void) => void leaving.add(fn);

function forget(client: string) {
  clients.delete(client);
  for (const fn of leaving) fn(client);
  if (!clients.size) dirty.clear();
}

// ---- The web version's pages -----------------------------------------------------------------

const resynced = new Set<() => void>();
/** Runs `fn` each time this page has caught up after losing its place, for what it told the desktop app before. */
export const onResynced = (fn: () => void) => void resynced.add(fn);

let first: { rev: number; stores: Record<string, any> } | null = null;
let since = 0;

function fetchAll() {
  first = callSync('snapshot', [], true) as NonNullable<typeof first>;
  since = first.rev;
}

/** Puts the desktop app's state in a store. `again` when it had one: the page's own fields stay. */
function open(name: string, again: boolean) {
  const { store, options, set } = mirrored.get(name)!;
  const full = first!.stores[name];
  // One this version of the desktop app's page doesn't have: the store works on its own.
  if (full === undefined) return;
  const state = store.getState() as State;
  const { own = [], wire } = options;
  let next: State;
  if (wire) next = wire.open(state, full);
  else {
    next = { ...full };
    for (const key of Object.keys(state)) if (typeof state[key] === 'function' || (again && own.includes(key))) next[key] = state[key];
  }
  set({ ...next, ...options.settle?.(next) }, true);
}

function take(message: { t: string; rev?: number; changes?: Record<string, Step[]> }) {
  if (!message.changes || message.rev! <= since) return;
  since = message.rev!;
  for (const [name, steps] of Object.entries(message.changes)) {
    const entry = mirrored.get(name);
    // Its module hasn't loaded here yet: the copy it will start from is kept current instead.
    if (!entry) {
      if (first && name in first.stores) first.stores[name] = patched(first.stores[name], steps);
      continue;
    }
    const { store, options, set } = entry;
    const state = store.getState();
    const next = options.wire ? options.wire.apply(state, steps, message.rev!) : patched(state, steps);
    set({ ...next, ...options.settle?.(next) }, true);
  }
}

// ---- Both -------------------------------------------------------------------------------------

/** See the top of the file. `name` is the same in every page. */
export function mirror(name: string, store: Store, options: Options = {}) {
  const client = isWebClient();
  if (!client && !isEngine()) return;
  const set = store.setState.bind(store) as Store['setState'];
  mirrored.set(name, { store, options, set });
  options.wire?.attach?.(store);

  const actions: State = {};
  const state = store.getState() as State;
  for (const key of Object.keys(state)) {
    if (typeof state[key] !== 'function' || options.ownActions?.includes(key)) continue;
    const wrap = options.async?.includes(key) ? engineAsync : engineSync;
    actions[key] = wrap(`${name}.${key}`, state[key]);
  }
  const patch = engineSync(`${name}.setState`, (p: State) => set(p));
  if (!client) {
    store.subscribe(() => changed(name));
    return;
  }
  set(actions);
  // Code that sets a store's state from outside it, rather than through an action.
  store.setState = ((p: State | ((s: State) => State)) => {
    const next = typeof p === 'function' ? p(store.getState()) : p;
    const own = Object.keys(next).filter((k) => options.own?.includes(k));
    if (own.length) set(Object.fromEntries(own.map((k) => [k, next[k]])));
    if (own.length < Object.keys(next).length) patch(Object.fromEntries(Object.entries(next).filter(([k]) => !own.includes(k))));
  }) as Store['setState'];
  if (!first) fetchAll();
  open(name, false);
}

if (isEngine()) {
  handle('snapshot', snapshot);
  setBeforeReply(sendChanges);
  onMessage('left', (m) => forget(m.from));
  onMessage('connected', () => [...clients].forEach(forget));
} else if (isWebClient()) {
  onMessage('changes', take);
  setResync(() => {
    fetchAll();
    for (const name of mirrored.keys()) open(name, true);
    for (const fn of resynced) fn();
  });
}
