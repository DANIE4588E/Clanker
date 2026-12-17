import { isDesktop, localJson, openExternal } from '@/platform/desktop';

/**
 * "Open with" on the desktop app: the apps Windows recommends for a file's type (as Explorer's
 * Open with menu lists them), opening a file in one, and which one was used last for each type,
 * which the file cards' button then opens with. Before any is picked, that's the system's default.
 * A window preference, kept in the page's storage rather than the synced settings.
 */

export type OpenApp = {
  /** For a desktop program, its path. */
  id: string;
  name: string;
  /** A PNG data URL. */
  icon?: string;
  /** The app Windows opens the type in by default. */
  default: boolean;
};

const KEY = 'clanker-open-with';
/** How long a type's list is trusted: apps get installed and defaults changed meanwhile. */
const FRESH_MS = 5 * 60_000;

const storage = () => (typeof localStorage === 'undefined' ? null : localStorage);

/** A file's type as the lists and choices are kept by: its extension, or '' for none. */
export function typeOf(name: string) {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

function lastUsedAll(): Record<string, string> {
  try {
    return JSON.parse(storage()?.getItem(KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

/** The app last used for a type, by id. */
export const lastUsed = (type: string): string | undefined => lastUsedAll()[type];

const listeners = new Set<() => void>();
let version = 0;

/** Calls `fn` when a type's last-used app or list changes (for useSyncExternalStore). */
export function onOpenWithChange(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Goes up with every change, for useSyncExternalStore. */
export const openWithVersion = () => version;

const changed = () => {
  version++;
  listeners.forEach((fn) => fn());
};

function remember(type: string, appId: string) {
  const all = lastUsedAll();
  if (all[type] === appId) return;
  all[type] = appId;
  try {
    storage()?.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage full or off: remembered until the window closes, no longer.
  }
  changed();
}

const lists = new Map<string, { at: number; apps: Promise<OpenApp[]> }>();

/** The cached list for a type, when there is one already; for drawing without waiting. */
const settled = new Map<string, OpenApp[]>();

/** The apps for a file's type, default first. None outside the desktop app or off Windows. */
export function appsFor(uri: string): Promise<OpenApp[]> {
  if (!isDesktop()) return Promise.resolve([]);
  const type = typeOf(uri);
  if (!type) return Promise.resolve([]);
  const hit = lists.get(type);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.apps;
  const apps = localJson<{ apps: OpenApp[] }>('/local/openwith/list', { target: uri })
    .then((r) => {
      const list = r.apps ?? [];
      settled.set(type, list);
      changed();
      return list;
    })
    // An older desktop host has no list; the button then opens with the default app.
    .catch(() => {
      lists.delete(type);
      return [] as OpenApp[];
    });
  lists.set(type, { at: Date.now(), apps });
  return apps;
}

/** The list for a type if it has been fetched, without fetching it. */
export const knownApps = (uri: string) => settled.get(typeOf(uri));

/** The app the button opens a type with: the one last used, else the default, else the first. */
export function preferredApp(type: string, apps: OpenApp[] | undefined) {
  if (!apps?.length) return undefined;
  const last = lastUsed(type);
  return apps.find((a) => a.id === last) ?? apps.find((a) => a.default) ?? apps[0];
}

/** Opens a file in an app from its type's list, remembering it; without one, in the default app. */
export async function openIn(uri: string, app?: OpenApp) {
  if (!app) {
    await openExternal(uri);
    return;
  }
  await localJson('/local/openwith/open', { target: uri, app: app.id });
  remember(typeOf(uri), app.id);
}

/**
 * Windows' own Open with dialog, for an app not in the list (it can make one the default too).
 * Its list is fetched again afterwards, as the default may have changed.
 */
export async function chooseApp(uri: string) {
  try {
    await localJson('/local/openwith/choose', { target: uri });
  } catch {
    await openExternal(uri);
  }
  lists.delete(typeOf(uri));
  void appsFor(uri);
}

/** Shows the file in the system's file manager, selected. */
export const revealFile = (uri: string) => openExternal(uri, true);
