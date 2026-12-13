import { create } from 'zustand';
import { uid } from '@/lib/storage';

/**
 * The desktop app's workbench: the sidebar on the right with the files of the chat or project on
 * screen, file viewers, browsers and terminals, in panes that split side by side or one above the
 * other. Each chat (and each project page) has its own: what's in it and whether it's open. Pinned
 * tabs are shared: they show in every chat's. A window preference, kept in the page's own storage
 * rather than the synced settings.
 */

/** new: an empty tab offering what to open, which becomes what's chosen. */
export type TabKind = 'files' | 'file' | 'browser' | 'terminal' | 'new';

export type WorkbenchTab = {
  id: string;
  kind: TabKind;
  /** file: the file's URI. */
  uri?: string;
  /**
   * files: the workspace it shows ("chat:<id>", "project:<id>", see Workspace), fixed when it was
   * pinned; without one it follows the screen.
   */
  workspace?: string;
  /** browser: the page it was last on. */
  url?: string;
  /** terminal: the shell ("powershell", "cmd", "bash", ...), the folder it started in, and its session in the desktop host. */
  shell?: string;
  cwd?: string;
  session?: string;
  /** What the tab says, when not derived from the rest (a page's title, say). */
  title?: string;
  /** Shown in every chat's workbench, at the front of its pane. */
  pinned?: boolean;
  /** A pinned tab's pane as last laid out, for opening one like it in other chats. */
  dock?: Dock;
  /** The chat a pinned tab was pinned in (its workbench's key): unpinned elsewhere, it goes back there. */
  origin?: string;
};

/** Where a pane sits in the workbench, as fractions of its width and height, and its id (the pinned tabs in it share it). */
export type Dock = { x: number; y: number; w: number; h: number; group: string };

export type PaneNode = { type: 'pane'; id: string; tabs: WorkbenchTab[]; active: string | null };
export type SplitNode = {
  type: 'split';
  id: string;
  /** row: side by side; column: one above the other. */
  dir: 'row' | 'column';
  /** The first child's share of the room, 0..1. */
  ratio: number;
  a: LayoutNode;
  b: LayoutNode;
};
export type LayoutNode = PaneNode | SplitNode;

/** One chat's workbench. */
type Board = { open: boolean; root: LayoutNode };

export const WORKBENCH_WIDTH = 520;
export const WORKBENCH_MIN = 320;
export const WORKBENCH_MAX = 1400;

const KEY = 'clanker-workbench';
const storage = () => (typeof localStorage === 'undefined' ? null : localStorage);

const newPane = (tabs: WorkbenchTab[] = []): PaneNode => ({ type: 'pane', id: uid(), tabs, active: tabs[0]?.id ?? null });
const defaultRoot = (): LayoutNode => newPane([{ id: uid(), kind: 'files' }]);

type Saved = { width: number | null; boards: Record<string, Board>; pinned: WorkbenchTab[] };
/** Before each chat had its own: one workbench for the whole window. */
type SavedBefore = { open: boolean; width: number | null; root: LayoutNode };

/** The one workbench saved before chats had their own, given to the first chat shown. */
let legacy: Board | null = null;

function load(): Saved {
  try {
    const raw = storage()?.getItem(KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Saved | SavedBefore;
      if ('boards' in saved && saved.boards) return { width: saved.width ?? null, boards: saved.boards, pinned: saved.pinned ?? [] };
      if ('root' in saved && saved.root?.type) {
        legacy = { open: saved.open, root: saved.root };
        return { width: saved.width ?? null, boards: {}, pinned: [] };
      }
    }
  } catch {
    // A broken save starts over.
  }
  return { width: null, boards: {}, pinned: [] };
}

/** Every pane, in reading order. */
export function panesOf(node: LayoutNode): PaneNode[] {
  return node.type === 'pane' ? [node] : [...panesOf(node.a), ...panesOf(node.b)];
}

/** The node with a pane replaced (or, with null, taken out and its split closed up). */
function replacePane(node: LayoutNode, id: string, next: LayoutNode | null): LayoutNode | null {
  if (node.type === 'pane') return node.id === id ? next : node;
  const a = replacePane(node.a, id, next);
  const b = replacePane(node.b, id, next);
  if (!a) return b;
  if (!b) return a;
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

function mapPanes(node: LayoutNode, fn: (p: PaneNode) => PaneNode): LayoutNode {
  if (node.type === 'pane') return fn(node);
  const a = mapPanes(node.a, fn);
  const b = mapPanes(node.b, fn);
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

function setRatioIn(node: LayoutNode, id: string, ratio: number): LayoutNode {
  if (node.type === 'pane') return node;
  if (node.id === id) return { ...node, ratio };
  const a = setRatioIn(node.a, id, ratio);
  const b = setRatioIn(node.b, id, ratio);
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

/** The pane holding a tab. */
export function paneOfTab(root: LayoutNode, tabId: string) {
  return panesOf(root).find((p) => p.tabs.some((t) => t.id === tabId));
}

/** Where a pane's pinned tabs end: they stay together at its front. */
const pinnedEnd = (tabs: WorkbenchTab[]) => {
  const at = tabs.findIndex((t) => !t.pinned);
  return at < 0 ? tabs.length : at;
};

/** Where each pane sits in the workbench, as fractions of its width and height. */
function rectsOf(node: LayoutNode, r: Omit<Dock, 'group'> = { x: 0, y: 0, w: 1, h: 1 }, out = new Map<string, Omit<Dock, 'group'>>()) {
  if (node.type === 'pane') return out.set(node.id, r);
  if (node.dir === 'row') {
    rectsOf(node.a, { ...r, w: r.w * node.ratio }, out);
    rectsOf(node.b, { ...r, x: r.x + r.w * node.ratio, w: r.w * (1 - node.ratio) }, out);
  } else {
    rectsOf(node.a, { ...r, h: r.h * node.ratio }, out);
    rectsOf(node.b, { ...r, y: r.y + r.h * node.ratio, h: r.h * (1 - node.ratio) }, out);
  }
  return out;
}

/** Nearly all of the workbench: a pane that size shares the first pane rather than splitting one off. */
const WHOLE = 0.98;

/** The pinned tabs with their panes as they are in `root`: where each sits, and which share one. */
function docked(root: LayoutNode, pinned: WorkbenchTab[]) {
  const rects = rectsOf(root);
  let changed = false;
  const next = pinned.map((t) => {
    const pane = paneOfTab(root, t.id);
    const r = pane && rects.get(pane.id);
    if (!pane || !r) return t;
    const dock: Dock = { x: r.x, y: r.y, w: r.w, h: r.h, group: pane.id };
    const d = t.dock;
    if (d && d.group === dock.group && (['x', 'y', 'w', 'h'] as const).every((k) => Math.abs(d[k] - dock[k]) < 0.001)) return t;
    changed = true;
    return { ...t, dock };
  });
  return changed ? next : pinned;
}

/**
 * A chat's layout brought up to date with the pinned tabs: ones unpinned or closed elsewhere leave,
 * closing a pane they leave empty, and its own copy of a pinned file goes. Ones pinned since it was last shown come in their own
 * pane, split off at the size and on the side they had, beside any of the same pane already here;
 * ones that had the whole workbench join its first pane.
 */
function withPinned(root: LayoutNode, pinned: WorkbenchTab[]): LayoutNode {
  const byId = new Map(pinned.map((t) => [t.id, t]));
  const pinnedFile = (t: WorkbenchTab) => t.kind === 'file' && pinned.some((p) => p.kind === 'file' && p.uri === t.uri);
  // Panes that held only tabs since unpinned or closed elsewhere: their window closes with them.
  const emptied: string[] = [];
  let next = mapPanes(root, (p) => {
    const tabs = p.tabs.filter((t) => (t.pinned ? byId.has(t.id) : !pinnedFile(t))).map((t) => byId.get(t.id) ?? t);
    if (tabs.length === p.tabs.length && tabs.every((t, i) => t === p.tabs[i])) return p;
    if (!tabs.length) emptied.push(p.id);
    return { ...p, tabs, active: tabs.some((t) => t.id === p.active) ? p.active : (tabs[0]?.id ?? null) };
  });
  for (const id of emptied) {
    // The last pane stays, offering what to open.
    if (next.type === 'split') next = replacePane(next, id, null) ?? next;
  }
  const present = new Set(panesOf(next).flatMap((p) => p.tabs.map((t) => t.id)));
  const missing = pinned.filter((t) => !present.has(t.id));
  // Those that shared a pane arrive together.
  const groups = new Map<string, WorkbenchTab[]>();
  for (const t of missing) {
    const g = t.dock && (t.dock.w < WHOLE || t.dock.h < WHOLE) ? t.dock.group : '';
    groups.set(g, [...(groups.get(g) ?? []), t]);
  }
  const addTo = (paneId: string, tabs: WorkbenchTab[]) =>
    (next = mapPanes(next, (p) => {
      if (p.id !== paneId) return p;
      const all = [...p.tabs];
      all.splice(pinnedEnd(all), 0, ...tabs);
      return { ...p, tabs: all, active: p.active ?? all[0].id };
    }));
  // The ones for the first pane before any split puts another pane first.
  for (const [group, tabs] of [...groups].sort(([a], [b]) => (a ? 1 : 0) - (b ? 1 : 0))) {
    const dock = tabs[0].dock;
    // A pane already here holding one of its group, from an earlier visit.
    const beside = group ? panesOf(next).find((p) => p.tabs.some((t) => t.pinned && t.dock?.group === group)) : undefined;
    if (!group || !dock) addTo(panesOf(next)[0].id, tabs);
    else if (beside) addTo(beside.id, tabs);
    else {
      // Split along the side it's narrower on, the pane where its edge was.
      const row = dock.w < WHOLE;
      const size = row ? dock.w : dock.h;
      const after = row ? dock.x > 0.001 : dock.y > 0.001;
      const own = newPane(tabs);
      const ratio = Math.min(0.9, Math.max(0.1, after ? 1 - size : size));
      next = { type: 'split', id: uid(), dir: row ? 'row' : 'column', ratio, a: after ? next : own, b: after ? own : next };
    }
  }
  return next;
}

/**
 * A closed workbench with nothing but the Files tab (and tabs pinned elsewhere): what a chat gets
 * anyway, so not saved. Tabs pinned in `key` itself are its own: they come back to it when unpinned.
 */
function isBlank({ open, root }: Board, key: string) {
  if (open || root.type !== 'pane') return false;
  const own = root.tabs.filter((t) => !t.pinned || t.origin === key);
  return own.length === 0 || (own.length === 1 && own[0].kind === 'files' && !own[0].workspace);
}

interface WorkbenchState {
  /** The chat whose workbench is on screen (see Workbench's boardKey); empty before the first. */
  key: string;
  /** The workbench on screen: shown or folded away, and its layout. */
  open: boolean;
  root: LayoutNode;
  /** Every other chat's workbench, by key. */
  boards: Record<string, Board>;
  /** The pinned tabs, as they are now: every chat's workbench shows them. */
  pinned: WorkbenchTab[];
  /** As dragged, or null for the default. Shared by every chat. */
  width: number | null;
  /** The pane last clicked in: new tabs go there. */
  focused: string | null;
  /** Panes in the order they were last focused, latest first, for "open beside". */
  recent: string[];
  /**
   * Things over the window (menus, dialogs) that the browsers, which are native views drawn above
   * the page, would otherwise hide.
   */
  covers: number;
  /**
   * Shows the chat `key`'s workbench, putting away the one on screen. With `carry`, the one on
   * screen becomes `key`'s instead (a new chat that just got its id), unless `key` has its own.
   */
  show: (key: string, carry?: boolean) => void;
  toggle: () => void;
  setOpen: (open: boolean) => void;
  setWidth: (width: number | null, save?: boolean) => void;
  focus: (paneId: string) => void;
  /**
   * Opens a tab and shows the sidebar. In `pane` if given, else the focused pane. A Files tab, or a
   * file already open, is shown where it is instead of opened twice. An empty tab showing in that
   * pane is filled rather than another opened beside it.
   */
  openTab: (tab: Omit<WorkbenchTab, 'id'>, pane?: string) => string;
  activate: (paneId: string, tabId: string) => void;
  /** Takes a tab away; a pane left empty in a split closes. Callers end its terminal or browser first. */
  removeTab: (tabId: string) => void;
  updateTab: (tabId: string, patch: Partial<WorkbenchTab>) => void;
  /**
   * Pins a tab (to the front of its pane, and into every chat's workbench), or unpins it. Unpinned
   * in the chat it was pinned in, it stays there; elsewhere, it goes back to that chat only. A
   * Files tab pinned keeps showing `screen`'s files (the workspace on screen) wherever it's shown;
   * unpinned back in its own chat, it follows the screen again.
   */
  setPinned: (tabId: string, pinned: boolean, screen?: string | null) => void;
  /** Splits a pane, with `tab` in the new half (when given). Returns the new pane's id. */
  split: (paneId: string, dir: 'row' | 'column', tab?: Omit<WorkbenchTab, 'id'>) => string;
  /** Closes a pane in a split; callers end its terminals and browsers first. */
  removePane: (paneId: string) => void;
  setRatio: (splitId: string, ratio: number, save?: boolean) => void;
  cover: () => () => void;
}

export const useWorkbench = create<WorkbenchState>()((set, get) => {
  const saved = load();
  const save = () => {
    const { key, open, width, root, boards, pinned } = get();
    const all = { ...boards };
    if (key) {
      if (isBlank({ open, root }, key)) delete all[key];
      else all[key] = { open, root };
    }
    try {
      storage()?.setItem(KEY, JSON.stringify({ width, boards: all, pinned } satisfies Saved));
    } catch {
      // Storage full or off: the layout lasts until the window closes.
    }
  };
  const commit = (patch: Partial<WorkbenchState>, persist = true) => {
    set(patch);
    if (persist) save();
  };
  /**
   * After the layout changed by the user's hand (a pin, a split, a divider dragged, a pane closed),
   * the pinned tabs take their panes as they now are. Not when a chat is shown: fitting pinned
   * tabs into its layout mustn't change where they open next.
   */
  const redock = () => {
    const next = docked(get().root, get().pinned);
    if (next !== get().pinned) commit({ pinned: next });
  };
  /**
   * Unpins a tab away from the chat it was pinned in: it leaves this chat (and, when they're next
   * shown, the others) and stays in that chat's workbench only, where it was, still running. A
   * Files tab there follows the screen again, or goes when that chat has its own.
   */
  const sendHome = (tab: WorkbenchTab, origin: string) => {
    const home: WorkbenchTab = { ...tab };
    delete home.pinned;
    delete home.dock;
    delete home.origin;
    if (home.kind === 'files') delete home.workspace;
    const boards = { ...get().boards };
    const board = boards[origin] ?? { open: false, root: defaultRoot() };
    let root = board.root;
    const there = paneOfTab(root, tab.id);
    const ownFiles = home.kind === 'files' && panesOf(root).some((p) => p.tabs.some((t) => t.id !== tab.id && t.kind === 'files' && !t.workspace));
    if (ownFiles) {
      if (there) {
        const tabs = there.tabs.filter((t) => t.id !== tab.id);
        const next: PaneNode = { ...there, tabs, active: there.active === tab.id ? (tabs[0]?.id ?? null) : there.active };
        root = replacePane(root, there.id, !tabs.length && root.type === 'split' ? null : next) ?? root;
      }
    } else if (there) {
      root = mapPanes(root, (p) => (p.id === there.id ? { ...p, tabs: p.tabs.map((t) => (t.id === tab.id ? home : t)) } : p));
    } else {
      const first = panesOf(root)[0].id;
      root = mapPanes(root, (p) => (p.id === first ? { ...p, tabs: [...p.tabs, home], active: p.active ?? home.id } : p));
    }
    boards[origin] = { ...board, root };
    commit({ boards, pinned: get().pinned.filter((t) => t.id !== tab.id) });
    // Hidden here, not closed: what it runs carries on in its own chat.
    get().removeTab(tab.id);
  };
  const targetPane = (pane?: string) => {
    const panes = panesOf(get().root);
    return panes.find((p) => p.id === pane) ?? panes.find((p) => p.id === get().focused) ?? panes[0];
  };
  /** The pinned tabs with one changed (or, with null, taken away), if it's one of them. */
  const pinnedWith = (tabId: string, next: ((t: WorkbenchTab) => WorkbenchTab) | null) => {
    const { pinned } = get();
    if (!pinned.some((t) => t.id === tabId)) return pinned;
    return next ? pinned.map((t) => (t.id === tabId ? next(t) : t)) : pinned.filter((t) => t.id !== tabId);
  };

  const root = defaultRoot();
  return {
    key: '',
    open: false,
    root,
    boards: saved.boards,
    pinned: saved.pinned,
    width: saved.width,
    focused: panesOf(root)[0].id,
    recent: [],
    covers: 0,
    show: (key, carry) => {
      const s = get();
      if (s.key === key) return;
      const boards = { ...s.boards };
      let pinned = s.pinned;
      if (s.key) {
        const leaving: Board = { open: s.open, root: s.root };
        if (carry && !boards[key]) {
          // Tabs pinned in the new chat now belong to the chat it became.
          const rehome = (t: WorkbenchTab) => (t.origin === s.key ? { ...t, origin: key } : t);
          boards[key] = { ...leaving, root: mapPanes(leaving.root, (p) => ({ ...p, tabs: p.tabs.map(rehome) })) };
          pinned = pinned.map(rehome);
        } else if (!isBlank(leaving, s.key)) boards[s.key] = leaving;
        else delete boards[s.key];
      }
      let board = boards[key];
      if (!board && legacy) board = legacy;
      legacy = null;
      delete boards[key];
      const next = board ?? { open: false, root: defaultRoot() };
      const root = withPinned(next.root, pinned);
      commit({ key, open: next.open, root, boards, pinned, focused: panesOf(root)[0]?.id ?? null, recent: [] });
    },
    toggle: () => commit({ open: !get().open }),
    setOpen: (open) => {
      if (get().open !== open) commit({ open });
    },
    setWidth: (width, persist) => commit({ width }, !!persist),
    focus: (paneId) => {
      if (get().focused === paneId) return;
      set({ focused: paneId, recent: [paneId, ...get().recent.filter((p) => p !== paneId)].slice(0, 8) });
    },
    openTab: (tab, pane) => {
      const root = get().root;
      const existing = panesOf(root)
        .flatMap((p) => p.tabs.map((t) => ({ p, t })))
        .find(
          ({ t }) =>
            // The Files that follows the screen: a pinned one showing another chat's is another thing.
            (tab.kind === 'files' && t.kind === 'files' && !t.workspace && !tab.workspace) ||
            (tab.kind === 'file' && t.kind === 'file' && t.uri === tab.uri)
        );
      if (existing) {
        commit({ open: true, root: mapPanes(root, (p) => (p.id === existing.p.id ? { ...p, active: existing.t.id } : p)) });
        get().focus(existing.p.id);
        return existing.t.id;
      }
      const target = targetPane(pane);
      const id = uid();
      const created = { ...tab, id };
      commit({
        open: true,
        root: mapPanes(root, (p) => {
          if (p.id !== target.id) return p;
          // Beside the active tab, as browsers open a new tab; in its place when it's an empty one.
          // Never among the pinned tabs, which keep the front.
          const at = p.tabs.findIndex((t) => t.id === p.active);
          const tabs = [...p.tabs];
          const fills = at >= 0 && tabs[at].kind === 'new';
          const where = at < 0 ? tabs.length : fills ? at : Math.max(at + 1, pinnedEnd(tabs));
          tabs.splice(where, fills ? 1 : 0, created);
          return { ...p, tabs, active: id };
        }),
      });
      get().focus(target.id);
      return id;
    },
    activate: (paneId, tabId) => {
      commit({ root: mapPanes(get().root, (p) => (p.id === paneId ? { ...p, active: tabId } : p)) });
      get().focus(paneId);
    },
    removeTab: (tabId) => {
      const root = get().root;
      const pane = paneOfTab(root, tabId);
      if (!pane) return;
      const at = pane.tabs.findIndex((t) => t.id === tabId);
      const tabs = pane.tabs.filter((t) => t.id !== tabId);
      const active = pane.active === tabId ? (tabs[Math.min(at, tabs.length - 1)]?.id ?? null) : pane.active;
      const next: PaneNode = { ...pane, tabs, active };
      // An emptied pane in a split goes; the last pane stays, empty, offering what to open.
      const closes = !tabs.length && root.type === 'split';
      // A pinned tab closed here is closed everywhere: other chats drop it when shown next.
      commit({ root: replacePane(root, pane.id, closes ? null : next) ?? defaultRoot(), pinned: pinnedWith(tabId, null) });
      if (closes && get().focused === pane.id) set({ focused: panesOf(get().root)[0]?.id ?? null });
      if (closes) redock();
    },
    updateTab: (tabId, patch) => {
      const root = mapPanes(get().root, (p) =>
        p.tabs.some((t) => t.id === tabId) ? { ...p, tabs: p.tabs.map((t) => (t.id === tabId ? { ...t, ...patch } : t)) } : p
      );
      commit({ root, pinned: pinnedWith(tabId, (t) => ({ ...t, ...patch })) });
    },
    setPinned: (tabId, pinned, screen) => {
      const root = get().root;
      const pane = paneOfTab(root, tabId);
      const tab = pane?.tabs.find((t) => t.id === tabId);
      if (!pane || !tab || !!tab.pinned === pinned) return;
      // An empty tab has nothing to keep; Files needs a chat or project whose files to keep showing.
      if (pinned && (tab.kind === 'new' || (tab.kind === 'files' && !tab.workspace && !screen))) return;
      const origin = get().pinned.find((t) => t.id === tabId)?.origin ?? tab.origin;
      // Unpinned away from the chat it was pinned in, it goes back there, and only there.
      if (!pinned && origin && origin !== get().key) return sendHome(tab, origin);
      const changed: WorkbenchTab = { ...tab, pinned };
      if (pinned) changed.origin = get().key;
      else {
        delete changed.pinned;
        delete changed.dock;
        delete changed.origin;
      }
      if (tab.kind === 'files') {
        if (pinned && !tab.workspace) changed.workspace = screen!;
        // Unpinned beside its own chat, it's that chat's Files again, following the screen; one
        // left over beside a chat that already has its own goes.
        if (!pinned && (origin === get().key || tab.workspace === screen)) {
          delete changed.workspace;
          const another = panesOf(root).some((p) => p.tabs.some((t) => t.id !== tabId && t.kind === 'files' && !t.workspace));
          if (another) return get().removeTab(tabId);
        }
      }
      const tabs = pane.tabs.filter((t) => t.id !== tabId);
      // Pinning puts it last among the pinned; unpinning, first after them.
      tabs.splice(pinnedEnd(tabs), 0, changed);
      commit({
        root: mapPanes(root, (p) => (p.id === pane.id ? { ...p, tabs } : p)),
        // Unpinned, it stays in this chat only: the others drop it when shown next.
        pinned: pinned ? [...get().pinned, changed] : pinnedWith(tabId, null),
      });
      redock();
    },
    split: (paneId, dir, tab) => {
      const pane = panesOf(get().root).find((p) => p.id === paneId);
      if (!pane) return paneId;
      const fresh = newPane(tab ? [{ ...tab, id: uid() }] : []);
      const node: SplitNode = { type: 'split', id: uid(), dir, ratio: 0.5, a: pane, b: fresh };
      commit({ open: true, root: replacePane(get().root, paneId, node) ?? node });
      get().focus(fresh.id);
      redock();
      return fresh.id;
    },
    removePane: (paneId) => {
      const root = get().root;
      if (root.type === 'pane') return;
      const gone = new Set(panesOf(root).find((p) => p.id === paneId)?.tabs.map((t) => t.id) ?? []);
      commit({ root: replacePane(root, paneId, null) ?? defaultRoot(), pinned: get().pinned.filter((t) => !gone.has(t.id)) });
      if (get().focused === paneId) set({ focused: panesOf(get().root)[0]?.id ?? null });
      redock();
    },
    setRatio: (splitId, ratio, persist) => {
      commit({ root: setRatioIn(get().root, splitId, Math.min(0.9, Math.max(0.1, ratio))) }, !!persist);
      // Once the drag ends.
      if (persist) redock();
    },
    cover: () => {
      set({ covers: get().covers + 1 });
      let done = false;
      return () => {
        if (done) return;
        done = true;
        set({ covers: Math.max(0, get().covers - 1) });
      };
    },
  };
});

/** Every tab of every chat's workbench, the one on screen included, and the pinned ones. */
export function allWorkbenchTabs(): WorkbenchTab[] {
  const { root, boards, pinned } = useWorkbench.getState();
  const roots = [root, ...Object.values(boards).map((b) => b.root), ...(legacy ? [legacy.root] : [])];
  const seen = new Map<string, WorkbenchTab>();
  for (const tab of [...roots.flatMap((r) => panesOf(r).flatMap((p) => p.tabs)), ...pinned]) seen.set(tab.id, tab);
  return [...seen.values()];
}
