import { create } from 'zustand';
import { uid } from '@/lib/storage';

/**
 * The desktop app's workbench: the sidebar on the right with the files of the chat or project on
 * screen, file viewers, browsers and terminals, in panes that split side by side or one above the
 * other. Each chat (and each project page) has its own: what's in it and whether it's open. Pinned
 * tabs are shared: they show in every chat's. A window preference, kept in the page's own storage
 * rather than the synced settings.
 */

/**
 * new: an empty tab offering what to open, which becomes what's chosen. side: the side chat, for
 * asking about the chat on screen without adding to it (one per chat). agents: the subagents the
 * chat on screen started, and what each is doing (one per chat). workflows: the workflow runs of the
 * chat or project on screen (see lib/workflows), one per chat like the boards. details: the context,
 * cache and time the chat on screen has used (one per chat).
 */
export type TabKind = 'files' | 'file' | 'browser' | 'terminal' | 'side' | 'agents' | 'board' | 'swarm' | 'workflows' | 'details' | 'new';

export type WorkbenchTab = {
  id: string;
  kind: TabKind;
  /** file: the local file's URI, or a hosted file's workspace-relative path. */
  uri?: string;
  /** file: the paired device hosting the workspace. Without it, `uri` is a local file URI. */
  deviceId?: string;
  /** file: the chat id, or `project:<id>` for a project workspace without a specific chat. */
  chatId?: string;
  /** file: the hosted file's path relative to its workspace root; never a local absolute path. */
  path?: string;
  /**
   * files: the workspace it shows ("chat:<id>", "project:<id>", see Workspace), fixed when it was
   * pinned; without one it follows the screen.
   */
  workspace?: string;
  /** browser: the page it was last on. */
  url?: string;
  /** browser: the chat's model drives it (see lib/tools/browser). */
  driven?: boolean;
  /** agents: the subagent shown, by its key (see agentKey in lib/subagents). */
  agent?: string;
  /**
   * workflows: the run shown, by its id (see lib/workflows). Without one the tab shows what it was
   * showing, or the runs of the chat on screen when it's new; a reply's run link sets it.
   */
  runId?: string;
  /** workflows: a workflow to show rather than the runs, by its id. */
  workflowId?: string;
  workflowRequest?: number;
  /** terminal: the shell ("powershell", "cmd", "bash", ...), the folder it started in, and its session in the desktop host. */
  shell?: string;
  cwd?: string;
  session?: string;
  /** terminal: the chat or project whose "last folder" this shell's moves feed (see the host's terminals). */
  remember?: string;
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

/** Where a pane sits, as fractions of the workbench's width and height. */
type Spot = Omit<Dock, 'group'>;

/**
 * A pane taken out of the sidebar, floating over the window: where it sits, in pixels from the
 * window's top left, and where it was in the sidebar, to dock it back there.
 */
export type FloatPane = { id: string; pane: PaneNode; x: number; y: number; w: number; h: number; dock?: Spot };
export type FloatRect = Pick<FloatPane, 'x' | 'y' | 'w' | 'h'>;
/** Where a floating window dropped on a pane of the sidebar goes: beside it on that side, or in it, its tabs joining the pane's. */
export type DockZone = 'left' | 'right' | 'top' | 'bottom' | 'center';

/** One chat's workbench. Floats, last on top: none in saves from before they could float. */
type Board = { open: boolean; root: LayoutNode; floats?: FloatPane[] };

/** A chat's panes: the sidebar's layout and the floating ones. */
type Panes = { root: LayoutNode; floats: FloatPane[] };

/** Old saves can hold one tab in two panes at once: the first copy stays, the rest go, and an emptied pane goes with them. */
function dedupe(panes: Panes): Panes {
  const seen = new Set<string>();
  let out = panes;
  for (const pane of everyPane(panes)) {
    const tabs = pane.tabs.filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true)));
    if (tabs.length === pane.tabs.length) continue;
    out = tabs.length
      ? mapEvery(out, (p) => (p.id === pane.id ? { ...p, tabs, active: tabs.some((t) => t.id === p.active) ? p.active : tabs[0]?.id ?? null } : p))
      : replaceEvery(out, pane.id, null);
  }
  return out;
}

export const WORKBENCH_WIDTH = 520;
export const WORKBENCH_MIN = 320;
export const WORKBENCH_MAX = 1400;

const KEY = 'clanker-workbench';
const storage = () => (typeof localStorage === 'undefined' ? null : localStorage);

const newPane = (tabs: WorkbenchTab[] = []): PaneNode => ({ type: 'pane', id: uid(), tabs, active: tabs[0]?.id ?? null });
const defaultRoot = (): LayoutNode => newPane();

/** open: whether the sidebar was showing when last saved, for the first chat shown after a reload. */
type Saved = { width: number | null; boards: Record<string, Board>; pinned: WorkbenchTab[]; open?: boolean };
/** Before each chat had its own: one workbench for the whole window. */
type SavedBefore = { open: boolean; width: number | null; root: LayoutNode };

/** The one workbench saved before chats had their own, given to the first chat shown. */
let legacy: Board | null = null;

function load(): Saved {
  try {
    const raw = storage()?.getItem(KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Saved | SavedBefore;
      if ('boards' in saved && saved.boards) {
        const boards: Record<string, Board> = {};
        for (const [key, board] of Object.entries(saved.boards)) boards[key] = { ...board, ...dedupe({ root: board.root, floats: board.floats ?? [] }) };
        return { width: saved.width ?? null, boards, pinned: saved.pinned ?? [], open: saved.open };
      }
      if ('root' in saved && saved.root?.type) {
        legacy = { open: saved.open, root: dedupe({ root: saved.root, floats: [] }).root };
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

/** Every pane of a chat's: the sidebar's, then the floating ones. */
export function everyPane({ root, floats }: Panes): PaneNode[] {
  return [...panesOf(root), ...floats.map((f) => f.pane)];
}

/** The pane holding a tab, in the sidebar or floating. */
export function paneWithTab(panes: Panes, tabId: string) {
  return everyPane(panes).find((p) => p.tabs.some((t) => t.id === tabId));
}

/** The floating window a pane is in, if it floats. */
export const floatOf = (floats: FloatPane[], paneId: string) => floats.find((f) => f.pane.id === paneId);

/** The sidebar with nothing in it: one pane, empty. */
const emptyRoot = (root: LayoutNode) => root.type === 'pane' && root.tabs.length === 0;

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

/** mapPanes over the sidebar and the floating panes both. */
function mapEvery({ root, floats }: Panes, fn: (p: PaneNode) => PaneNode): Panes {
  let changed = false;
  const next = floats.map((f) => {
    const pane = fn(f.pane);
    if (pane === f.pane) return f;
    changed = true;
    return { ...f, pane };
  });
  return { root: mapPanes(root, fn), floats: changed ? next : floats };
}

/**
 * A pane replaced, or with null taken out: a floating one's window closes; in the sidebar its split
 * closes up, and the last pane left becomes an empty one.
 */
function replaceEvery({ root, floats }: Panes, id: string, next: PaneNode | null): Panes {
  const float = floatOf(floats, id);
  if (float) return { root, floats: next ? floats.map((f) => (f === float ? { ...f, pane: next } : f)) : floats.filter((f) => f !== float) };
  return { root: replacePane(root, id, next) ?? newPane(), floats };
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

/** A pane split off the layout, along the side `spot` is narrower on, at its size, where its edge was. */
function splitOff(root: LayoutNode, own: PaneNode, spot: Spot): LayoutNode {
  const row = spot.w < WHOLE;
  const size = row ? spot.w : spot.h;
  const after = row ? spot.x > 0.001 : spot.y > 0.001;
  const ratio = Math.min(0.9, Math.max(0.1, after ? 1 - size : size));
  return { type: 'split', id: uid(), dir: row ? 'row' : 'column', ratio, a: after ? root : own, b: after ? own : root };
}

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
function replacesLocalTab(pinned: WorkbenchTab[], tab: WorkbenchTab) {
  if (tab.kind === 'files' && !tab.workspace) return pinned.some((p) => p.kind === 'files' && !p.workspace);
  return tab.kind === 'file' && pinned.some((p) => p.kind === 'file' && p.uri === tab.uri && p.deviceId === tab.deviceId && p.chatId === tab.chatId && p.path === tab.path);
}

function withPinned(root: LayoutNode, pinned: WorkbenchTab[], afloat: Set<string>): LayoutNode {
  const byId = new Map(pinned.map((t) => [t.id, t]));
  // Panes that held only tabs since unpinned or closed elsewhere: their window closes with them.
  const emptied: string[] = [];
  let next = mapPanes(root, (p) => {
    const tabs = p.tabs.filter((t) => (t.pinned ? byId.has(t.id) : !replacesLocalTab(pinned, t))).map((t) => byId.get(t.id) ?? t);
    if (tabs.length === p.tabs.length && tabs.every((t, i) => t === p.tabs[i])) return p;
    if (!tabs.length) emptied.push(p.id);
    return { ...p, tabs, active: tabs.some((t) => t.id === p.active) ? p.active : (tabs[0]?.id ?? null) };
  });
  for (const id of emptied) {
    // The last pane stays, offering what to open.
    if (next.type === 'split') next = replacePane(next, id, null) ?? next;
  }
  const present = new Set(panesOf(next).flatMap((p) => p.tabs.map((t) => t.id)));
  const missing = pinned.filter((t) => !afloat.has(t.id) && !present.has(t.id));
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
    else next = splitOff(next, newPane(tabs), dock);
  }
  return next;
}

/**
 * withPinned for a chat's floating panes too: ones holding only tabs since unpinned or closed
 * elsewhere close, and pinned tabs already floating aren't added to the sidebar again.
 */
function withPinnedEvery({ root, floats }: Panes, pinned: WorkbenchTab[]): Panes {
  const byId = new Map(pinned.map((t) => [t.id, t]));
  const floating = floats
    .map((f) => {
      const tabs = f.pane.tabs.filter((t) => (t.pinned ? byId.has(t.id) : !replacesLocalTab(pinned, t))).map((t) => byId.get(t.id) ?? t);
      if (tabs.length === f.pane.tabs.length && tabs.every((t, i) => t === f.pane.tabs[i])) return f;
      const active = tabs.some((t) => t.id === f.pane.active) ? f.pane.active : (tabs[0]?.id ?? null);
      return { ...f, pane: { ...f.pane, tabs, active } };
    })
    .filter((f) => f.pane.tabs.length > 0);
  const afloat = new Set(floating.flatMap((f) => f.pane.tabs.map((t) => t.id)));
  return { root: withPinned(root, pinned, afloat), floats: floating };
}

/**
 * An empty, closed workbench only inherits tabs pinned elsewhere. Skip saving it. Tabs pinned in `key` itself are its own: they come back to it when unpinned.
 */
function isBlank({ open, root, floats }: Board, key: string) {
  if (open || floats?.length || root.type !== 'pane') return false;
  const own = root.tabs.filter((t) => !t.pinned || t.origin === key);
  return own.length === 0;
}

interface WorkbenchState {
  /** The chat whose workbench is on screen (see Workbench's boardKey); empty before the first. */
  key: string;
  /** The workbench on screen: shown or folded away, and its layout. */
  open: boolean;
  /**
   * Open only because the chat before it was and a tab is pinned (see show). Its own state is still
   * folded, and that's what is saved: unpin the tabs and the chats passed through are folded again.
   */
  held: boolean;
  root: LayoutNode;
  /** Its panes floating over the window, last on top. They show whether the sidebar is open or not. */
  floats: FloatPane[];
  /** Every other chat's workbench, by key. */
  boards: Record<string, Board>;
  /** The pinned tabs, as they are now: every chat's workbench shows them. */
  pinned: WorkbenchTab[];
  /** As dragged, or null for the default. Shared by every chat. */
  width: number | null;
  /** The pane last clicked in (in the sidebar or floating): new tabs go there. */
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
   * With `keepOpen`, an open sidebar stays open for `key` while a tab is pinned in it.
   */
  show: (key: string, carry?: boolean, keepOpen?: boolean) => void;
  toggle: () => void;
  setOpen: (open: boolean) => void;
  setWidth: (width: number | null, save?: boolean) => void;
  focus: (paneId: string) => void;
  /**
   * Opens a tab and shows the sidebar. In `pane` if given, else the focused pane. A Files tab, the
   * side chat, or a file already open, is shown where it is instead of opened twice. An empty tab showing in that
   * pane is filled rather than another opened beside it.
   */
  openTab: (tab: Omit<WorkbenchTab, 'id'>, pane?: string) => string;
  /**
   * The browser tab the model of the chat `key` drives. These four work on that chat's workbench
   * whether or not it's the one on screen.
   */
  drivenTab: (key: string) => WorkbenchTab | undefined;
  /** Brings that tab to the front and opens the sidebar, first making it, with `id` and `url`, if it isn't there. */
  showDriven: (key: string, id: string, url?: string) => void;
  patchDriven: (key: string, id: string, patch: Partial<WorkbenchTab>) => void;
  removeDriven: (key: string, id: string) => void;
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
  /**
   * Takes a pane out of the sidebar into a window floating over the app, at `rect`. The sidebar
   * stays as it is, open or folded.
   */
  detachPane: (paneId: string, rect: FloatRect) => void;
  /** Takes a tab out of its pane into a floating window of its own, at `rect`. */
  detachTab: (tabId: string, rect: FloatRect) => void;
  /** Puts a floating pane back in the sidebar, where it was taken from (or below what's there), and opens it. */
  dockFloat: (floatId: string) => void;
  /** Puts a floating pane back in the sidebar at a pane of it: split off on `zone`'s side, or joining it. */
  dockFloatAt: (floatId: string, paneId: string, zone: DockZone) => void;
  /** Moves a tab, floating, back into the sidebar's last focused pane. */
  dockTab: (tabId: string) => void;
  /**
   * Drops a dragged tab onto a pane. It joins the pane's tabs (zone "center", at `index` in its
   * strip), or the pane splits and the tab goes into the new half (zone "left"/"right"/"top"/
   * "bottom"). A floating window holds one pane and never splits: a tab dropped on it joins it.
   * Dropped back in its own pane, the tab just reorders.
   */
  moveTab: (tabId: string, paneId: string, zone: DockZone, index?: number) => void;
  /** Moves or resizes a floating window. */
  placeFloat: (floatId: string, rect: FloatRect, save?: boolean) => void;
  cover: () => () => void;
}

export const useWorkbench = create<WorkbenchState>()((set, get) => {
  const saved = load();
  const save = () => {
    const { key, open: showing, held, width, root, floats, boards, pinned } = get();
    const all = { ...boards };
    if (key) {
      const open = showing && !held;
      if (isBlank({ open, root, floats }, key)) delete all[key];
      else all[key] = { open, root, floats };
    }
    try {
      storage()?.setItem(KEY, JSON.stringify({ width, boards: all, pinned, open: showing } satisfies Saved));
    } catch {
      // Storage full or off: the layout lasts until the window closes.
    }
  };
  const commit = (patch: Partial<WorkbenchState>, persist = true) => {
    // Opened or folded by anything but a switch of chats, that's the chat's own state from here on.
    set(patch.open === undefined ? patch : { held: false, ...patch });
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
    let panes: Panes = { root: board.root, floats: board.floats ?? [] };
    const there = paneWithTab(panes, tab.id);
    const ownFiles = home.kind === 'files' && everyPane(panes).some((p) => p.tabs.some((t) => t.id !== tab.id && t.kind === 'files' && !t.workspace));
    if (ownFiles) {
      if (there) {
        const tabs = there.tabs.filter((t) => t.id !== tab.id);
        const next: PaneNode = { ...there, tabs, active: there.active === tab.id ? (tabs[0]?.id ?? null) : there.active };
        const closes = !tabs.length && (panes.root.type === 'split' || !!floatOf(panes.floats, there.id));
        panes = replaceEvery(panes, there.id, closes ? null : next);
      }
    } else if (there) {
      panes = mapEvery(panes, (p) => (p.id === there.id ? { ...p, tabs: p.tabs.map((t) => (t.id === tab.id ? home : t)) } : p));
    } else {
      const first = panesOf(panes.root)[0].id;
      panes = mapEvery(panes, (p) => (p.id === first ? { ...p, tabs: [...p.tabs, home], active: p.active ?? home.id } : p));
    }
    boards[origin] = { ...board, ...panes };
    commit({ boards, pinned: get().pinned.filter((t) => t.id !== tab.id) });
    // Hidden here, not closed: what it runs carries on in its own chat.
    get().removeTab(tab.id);
  };
  const targetPane = (pane?: string) => {
    const panes = everyPane(get());
    return panes.find((p) => p.id === pane) ?? panes.find((p) => p.id === get().focused) ?? panes[0];
  };
  /** The sidebar's pane last focused, for what goes in the sidebar. */
  const dockedPane = () => {
    const panes = panesOf(get().root);
    const ids = [get().focused, ...get().recent];
    return ids.map((id) => panes.find((p) => p.id === id)).find(Boolean) ?? panes[0];
  };
  /** A floating window brought to the top, if it isn't already. */
  const raise = (floatId: string) => {
    const { floats } = get();
    const at = floats.findIndex((f) => f.id === floatId);
    if (at < 0 || at === floats.length - 1) return;
    set({ floats: [...floats.slice(0, at), ...floats.slice(at + 1), floats[at]] });
  };
  /** A chat's panes, on screen or put away. */
  const panesFor = (key: string): Panes => {
    const s = get();
    if (s.key === key) return { root: s.root, floats: s.floats };
    const board = s.boards[key];
    return { root: board?.root ?? defaultRoot(), floats: board?.floats ?? [] };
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
    held: false,
    root,
    floats: [],
    boards: saved.boards,
    pinned: saved.pinned,
    width: saved.width,
    focused: panesOf(root)[0].id,
    recent: [],
    covers: 0,
    show: (key, carry, keepOpen) => {
      const s = get();
      if (s.key === key) return;
      const boards = { ...s.boards };
      let pinned = s.pinned;
      // Still the same sidebar: shown as it was.
      const carried = !!s.key && !!carry && !boards[key];
      if (s.key) {
        const leaving: Board = { open: s.open && !s.held, root: s.root, floats: s.floats };
        if (carried) {
          // Tabs pinned in the new chat now belong to the chat it became.
          const rehome = (t: WorkbenchTab) => (t.origin === s.key ? { ...t, origin: key } : t);
          boards[key] = { open: leaving.open, ...mapEvery({ root: s.root, floats: s.floats }, (p) => ({ ...p, tabs: p.tabs.map(rehome) })) };
          pinned = pinned.map(rehome);
        } else if (!isBlank(leaving, s.key)) boards[s.key] = leaving;
        else delete boards[s.key];
      }
      let board = boards[key];
      if (!board && legacy) board = legacy;
      legacy = null;
      delete boards[key];
      const next = board ?? { open: false, root: defaultRoot() };
      const { root, floats } = withPinnedEvery({ root: next.root, floats: next.floats ?? [] }, pinned);
      const wasOpen = s.key ? s.open : !!saved.open;
      // Only for a tab pinned in the sidebar: floating ones show whether it's open or not.
      const pinnedHere = panesOf(root).some((p) => p.tabs.some((t) => t.pinned));
      const held = !next.open && wasOpen && (carried || (!!keepOpen && pinnedHere));
      commit({ key, open: next.open || held, held, root, floats, boards, pinned, focused: panesOf(root)[0]?.id ?? null, recent: [] });
    },
    toggle: () => commit({ open: !get().open }),
    setOpen: (open) => {
      if (get().open !== open) commit({ open });
    },
    setWidth: (width, persist) => commit({ width }, !!persist),
    focus: (paneId) => {
      const float = floatOf(get().floats, paneId);
      if (float) raise(float.id);
      if (get().focused === paneId) return;
      set({ focused: paneId, recent: [paneId, ...get().recent.filter((p) => p !== paneId)].slice(0, 8) });
    },
    openTab: (tab, pane) => {
      const { root, floats } = get();
      const existing = everyPane({ root, floats })
        .flatMap((p) => p.tabs.map((t) => ({ p, t })))
        .find(
          ({ t }) =>
            // The Files that follows the screen: a pinned one showing another chat's is another thing.
            (tab.kind === 'files' && t.kind === 'files' && !t.workspace && !tab.workspace) ||
            (tab.kind === 'side' && t.kind === 'side') ||
            (tab.kind === 'agents' && t.kind === 'agents') ||
            (tab.kind === 'board' && t.kind === 'board') ||
            (tab.kind === 'swarm' && t.kind === 'swarm') ||
            (tab.kind === 'workflows' && t.kind === 'workflows') ||
            (tab.kind === 'details' && t.kind === 'details') ||
            (tab.kind === 'file' && t.kind === 'file' && t.uri === tab.uri && t.deviceId === tab.deviceId && t.chatId === tab.chatId && t.path === tab.path)
        );
      // The sidebar opens for what's in it; a floating window shows anyway.
      const opens = (paneId: string) => get().open || !floatOf(floats, paneId);
      if (existing) {
        // The Subagents and Workflows tabs show the agent or run they were opened for. Opening
        // Workflows with neither leaves the tab on whatever it was showing.
        const show =
          tab.kind === 'agents' && tab.agent
            ? { agent: tab.agent }
            : tab.kind === 'workflows' && (tab.runId || tab.workflowId)
              ? { runId: tab.runId, workflowId: tab.workflowId, workflowRequest: (existing.t.workflowRequest ?? 0) + 1 }
              : null;
        const tabs = (p: PaneNode) => (show ? p.tabs.map((t) => (t.id === existing.t.id ? { ...t, ...show } : t)) : p.tabs);
        commit({
          open: opens(existing.p.id),
          // Shown in every chat, a pinned tab keeps the run it was last opened for.
          ...(show ? { pinned: pinnedWith(existing.t.id, (t) => ({ ...t, ...show })) } : null),
          ...mapEvery({ root, floats }, (p) => (p.id === existing.p.id ? { ...p, tabs: tabs(p), active: existing.t.id } : p)),
        });
        get().focus(existing.p.id);
        return existing.t.id;
      }
      const target = targetPane(pane);
      const id = uid();
      const created = { ...tab, id };
      commit({
        open: opens(target.id),
        ...mapEvery({ root, floats }, (p) => {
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
    drivenTab: (key) =>
      everyPane(panesFor(key))
        .flatMap((p) => p.tabs)
        // One pinned in another chat shows here too, but is that chat's to drive.
        .find((t) => t.kind === 'browser' && t.driven && (!t.pinned || t.origin === key)),
    showDriven: (key, id, url) => {
      let panes = panesFor(key);
      let pane = paneWithTab(panes, id);
      if (!pane) {
        const target = panesOf(panes.root)[0];
        const tab: WorkbenchTab = { id, kind: 'browser', driven: true, url };
        panes = mapEvery(panes, (p) => (p.id === target.id ? { ...p, tabs: [...p.tabs.filter((t) => t.kind !== 'new'), tab], active: id } : p));
        pane = target;
      } else panes = mapEvery(panes, (p) => (p.id === pane!.id ? { ...p, active: id } : p));
      if (get().key === key) commit({ ...panes, open: true });
      else commit({ boards: { ...get().boards, [key]: { open: true, ...panes } } });
    },
    patchDriven: (key, id, patch) => {
      if (get().key === key || get().pinned.some((t) => t.id === id)) return get().updateTab(id, patch);
      const board = get().boards[key];
      if (!board) return;
      const panes = mapEvery({ root: board.root, floats: board.floats ?? [] }, (p) =>
        p.tabs.some((t) => t.id === id) ? { ...p, tabs: p.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) } : p
      );
      commit({ boards: { ...get().boards, [key]: { ...board, ...panes } } });
    },
    removeDriven: (key, id) => {
      if (get().key === key) return get().removeTab(id);
      const board = get().boards[key];
      if (!board) return;
      let panes: Panes = { root: board.root, floats: board.floats ?? [] };
      const pane = paneWithTab(panes, id);
      if (!pane) return;
      const tabs = pane.tabs.filter((t) => t.id !== id);
      const next: PaneNode = { ...pane, tabs, active: pane.active === id ? (tabs[0]?.id ?? null) : pane.active };
      panes = replaceEvery(panes, pane.id, !tabs.length && (panes.root.type === 'split' || !!floatOf(panes.floats, pane.id)) ? null : next);
      commit({ boards: { ...get().boards, [key]: { ...board, ...panes } }, pinned: pinnedWith(id, null) });
    },
    activate: (paneId, tabId) => {
      commit(mapEvery(get(), (p) => (p.id === paneId ? { ...p, active: tabId } : p)));
      get().focus(paneId);
    },
    removeTab: (tabId) => {
      const { root, floats } = get();
      const pane = paneWithTab({ root, floats }, tabId);
      if (!pane) return;
      const floating = !!floatOf(floats, pane.id);
      const at = pane.tabs.findIndex((t) => t.id === tabId);
      const tabs = pane.tabs.filter((t) => t.id !== tabId);
      const active = pane.active === tabId ? (tabs[Math.min(at, tabs.length - 1)]?.id ?? null) : pane.active;
      const next: PaneNode = { ...pane, tabs, active };
      // An emptied pane in a split goes, and a floating one's window closes; the last pane in the
      // sidebar stays, empty, offering what to open.
      const closes = !tabs.length && (floating || root.type === 'split');
      // A pinned tab closed here is closed everywhere: other chats drop it when shown next.
      commit({ ...replaceEvery({ root, floats }, pane.id, closes ? null : next), pinned: pinnedWith(tabId, null) });
      if (closes && get().focused === pane.id) set({ focused: panesOf(get().root)[0]?.id ?? null });
      if (closes && !floating) redock();
    },
    updateTab: (tabId, patch) => {
      const panes = mapEvery(get(), (p) =>
        p.tabs.some((t) => t.id === tabId) ? { ...p, tabs: p.tabs.map((t) => (t.id === tabId ? { ...t, ...patch } : t)) } : p
      );
      commit({ ...panes, pinned: pinnedWith(tabId, (t) => ({ ...t, ...patch })) });
    },
    setPinned: (tabId, pinned, screen) => {
      const { root, floats } = get();
      const pane = paneWithTab({ root, floats }, tabId);
      const tab = pane?.tabs.find((t) => t.id === tabId);
      if (!pane || !tab || !!tab.pinned === pinned) return;
      if (pinned && tab.kind === 'new') return;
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
        // Without a workspace the pinned explorer follows the active chat.
        if (pinned && !tab.workspace && screen) changed.workspace = screen;
        // Unpinned beside its own chat, it's that chat's Files again, following the screen; one
        // left over beside a chat that already has its own goes.
        if (!pinned && (origin === get().key || tab.workspace === screen)) {
          delete changed.workspace;
          const another = everyPane({ root, floats }).some((p) => p.tabs.some((t) => t.id !== tabId && t.kind === 'files' && !t.workspace));
          if (another) return get().removeTab(tabId);
        }
      }
      const tabs = pane.tabs.filter((t) => t.id !== tabId);
      // Pinning puts it last among the pinned; unpinning, first after them.
      tabs.splice(pinnedEnd(tabs), 0, changed);
      commit({
        ...mapEvery({ root, floats }, (p) => (p.id === pane.id ? { ...p, tabs } : p)),
        // Unpinned, it stays in this chat only: the others drop it when shown next.
        pinned: pinned ? [...get().pinned, changed] : pinnedWith(tabId, null),
      });
      redock();
    },
    split: (paneId, dir, tab) => {
      // Floating windows hold one pane: splitting one splits the sidebar's instead.
      const pane = panesOf(get().root).find((p) => p.id === paneId) ?? dockedPane();
      if (!pane) return paneId;
      const fresh = newPane(tab ? [{ ...tab, id: uid() }] : []);
      const node: SplitNode = { type: 'split', id: uid(), dir, ratio: 0.5, a: pane, b: fresh };
      commit({ open: true, root: replacePane(get().root, paneId, node) ?? node });
      get().focus(fresh.id);
      redock();
      return fresh.id;
    },
    removePane: (paneId) => {
      const { root, floats } = get();
      const float = floatOf(floats, paneId);
      if (float) {
        const gone = new Set(float.pane.tabs.map((t) => t.id));
        commit({ floats: floats.filter((f) => f !== float), pinned: get().pinned.filter((t) => !gone.has(t.id)) });
        if (get().focused === paneId) set({ focused: panesOf(root)[0]?.id ?? null });
        return;
      }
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
    detachPane: (paneId, rect) => {
      const { root, floats } = get();
      const pane = panesOf(root).find((p) => p.id === paneId);
      if (!pane) return;
      const dock = rectsOf(root).get(paneId);
      // The last pane taken out leaves the sidebar an empty one, offering what to open; it stays open.
      const rest = replacePane(root, paneId, null) ?? newPane();
      commit({ root: rest, floats: [...floats, { id: uid(), pane, ...rect, dock }] });
      get().focus(pane.id);
      redock();
    },
    detachTab: (tabId, rect) => {
      const { root, floats } = get();
      const pane = paneWithTab({ root, floats }, tabId);
      const tab = pane?.tabs.find((t) => t.id === tabId);
      if (!pane || !tab) return;
      const floating = !!floatOf(floats, pane.id);
      // Alone in its pane, the pane is what floats; alone in a floating window, it already does.
      if (pane.tabs.length === 1) {
        if (!floating) get().detachPane(pane.id, rect);
        return;
      }
      const at = pane.tabs.findIndex((t) => t.id === tabId);
      const tabs = pane.tabs.filter((t) => t.id !== tabId);
      const active = pane.active === tabId ? (tabs[Math.min(at, tabs.length - 1)]?.id ?? null) : pane.active;
      const rest = replaceEvery({ root, floats }, pane.id, { ...pane, tabs, active });
      const own = newPane([tab]);
      const dock = floating ? undefined : rectsOf(root).get(pane.id);
      commit({ ...rest, floats: [...rest.floats, { id: uid(), pane: own, ...rect, dock }] });
      get().focus(own.id);
    },
    dockFloat: (floatId) => {
      const { root, floats } = get();
      const float = floats.find((f) => f.id === floatId);
      if (!float) return;
      // Into an empty sidebar it's the whole of it; otherwise it goes back where it was, or below.
      const spot = float.dock && (float.dock.w < WHOLE || float.dock.h < WHOLE) ? float.dock : { x: 0, y: 0.5, w: 1, h: 0.5 };
      const next = emptyRoot(root) ? float.pane : splitOff(root, float.pane, spot);
      commit({ root: next, floats: floats.filter((f) => f !== float), open: true });
      get().focus(float.pane.id);
      redock();
    },
    dockFloatAt: (floatId, paneId, zone) => {
      const { root, floats } = get();
      const float = floats.find((f) => f.id === floatId);
      const target = panesOf(root).find((p) => p.id === paneId);
      if (!float || !target) return get().dockFloat(floatId);
      let next: LayoutNode;
      let focus = float.pane.id;
      if (emptyRoot(root)) next = float.pane;
      else if (zone === 'center') {
        // Its pinned tabs join the pinned at the front, the rest go last; what it showed stays shown.
        const pinned = float.pane.tabs.filter((t) => t.pinned);
        const rest = float.pane.tabs.filter((t) => !t.pinned);
        const tabs = [...target.tabs];
        tabs.splice(pinnedEnd(tabs), 0, ...pinned);
        tabs.push(...rest);
        next = replacePane(root, target.id, { ...target, tabs, active: float.pane.active ?? target.active }) ?? root;
        focus = target.id;
      } else {
        const first = zone === 'left' || zone === 'top';
        const node: SplitNode = {
          type: 'split',
          id: uid(),
          dir: zone === 'left' || zone === 'right' ? 'row' : 'column',
          ratio: 0.5,
          a: first ? float.pane : target,
          b: first ? target : float.pane,
        };
        next = replacePane(root, target.id, node) ?? node;
      }
      commit({ root: next, floats: floats.filter((f) => f !== float), open: true });
      get().focus(focus);
      redock();
    },
    dockTab: (tabId) => {
      const { floats } = get();
      const float = floats.find((f) => f.pane.tabs.some((t) => t.id === tabId));
      const tab = float?.pane.tabs.find((t) => t.id === tabId);
      if (!float || !tab) return;
      if (float.pane.tabs.length === 1) return get().dockFloat(float.id);
      const target = dockedPane();
      const panes = mapEvery(get(), (p) => {
        if (p.id === float.pane.id) {
          const tabs = p.tabs.filter((t) => t.id !== tabId);
          return { ...p, tabs, active: p.active === tabId ? (tabs[0]?.id ?? null) : p.active };
        }
        if (p.id !== target.id) return p;
        const tabs = [...p.tabs];
        // Pinned, it joins the pinned at the front; otherwise it goes last.
        tabs.splice(tab.pinned ? pinnedEnd(tabs) : tabs.length, 0, tab);
        return { ...p, tabs, active: tabId };
      });
      commit({ ...panes, open: true });
      get().focus(target.id);
      redock();
    },
    moveTab: (tabId, paneId, zone, index) => {
      const { root, floats } = get();
      const from = paneWithTab({ root, floats }, tabId);
      const tab = from?.tabs.find((t) => t.id === tabId);
      const target = everyPane({ root, floats }).find((p) => p.id === paneId);
      if (!from || !tab || !target) return;
      const same = from.id === target.id;
      // A floating window holds one pane: what's dropped on it joins it, none is split off it.
      const split = zone !== 'center' && !floatOf(floats, target.id);
      const at = from.tabs.findIndex((t) => t.id === tabId);
      const rest = from.tabs.filter((t) => t.id !== tabId);
      // Back in its own pane: it just moves along the strip (nothing to split off when it's alone).
      if (same && (!split || from.tabs.length === 1)) {
        if (split || index === undefined) return;
        const tabs = [...rest];
        const lo = tab.pinned ? 0 : pinnedEnd(tabs);
        const hi = tab.pinned ? pinnedEnd(tabs) : tabs.length;
        const to = Math.min(Math.max(index > at ? index - 1 : index, lo), hi);
        if (to === at) return;
        tabs.splice(to, 0, tab);
        commit({ ...mapEvery({ root, floats }, (p) => (p.id === from.id ? { ...p, tabs } : p)) });
        redock();
        return;
      }
      // Take it out; a pane left empty goes, closing its window or closing up its split.
      const drops = rest.length
        ? mapEvery({ root, floats }, (p) =>
            p.id === from.id ? { ...p, tabs: rest, active: from.active === tabId ? (rest[Math.min(at, rest.length - 1)]?.id ?? null) : from.active } : p
          )
        : replaceEvery({ root, floats }, from.id, null);
      if (split) {
        // Splitting off the pane it came from: it's out of that pane now, so the split carries the trimmed one.
        const kept = same ? { ...target, tabs: rest, active: from.active === tabId ? (rest[Math.min(at, rest.length - 1)]?.id ?? null) : from.active } : target;
        const own = newPane([tab]);
        const first = zone === 'left' || zone === 'top';
        const node: SplitNode = {
          type: 'split',
          id: uid(),
          dir: zone === 'left' || zone === 'right' ? 'row' : 'column',
          ratio: 0.5,
          a: first ? own : kept,
          b: first ? kept : own,
        };
        commit({ ...drops, root: replacePane(drops.root, target.id, node) ?? node, open: true });
        get().focus(own.id);
        redock();
        return;
      }
      // Join the pane: pinned tabs keep the front, the rest go where it was dropped (or last).
      const tabs = [...target.tabs];
      const where = index ?? (tab.pinned ? pinnedEnd(tabs) : tabs.length);
      const boundary = pinnedEnd(tabs);
      const insert = tab.pinned ? Math.min(where, boundary) : Math.max(where, boundary);
      tabs.splice(Math.max(0, insert), 0, tab);
      // The sidebar opens for what docks into it; a floating window shows anyway.
      commit({ ...mapEvery(drops, (p) => (p.id === target.id ? { ...p, tabs, active: tabId } : p)), open: floatOf(floats, target.id) ? get().open : true });
      get().focus(target.id);
      redock();
    },
    placeFloat: (floatId, rect, persist) => {
      commit({ floats: get().floats.map((f) => (f.id === floatId ? { ...f, ...rect } : f)) }, !!persist);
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
  const { root, floats, boards, pinned } = useWorkbench.getState();
  const all: Panes[] = [{ root, floats }, ...Object.values(boards).map((b) => ({ root: b.root, floats: b.floats ?? [] })), ...(legacy ? [{ root: legacy.root, floats: [] }] : [])];
  const seen = new Map<string, WorkbenchTab>();
  for (const tab of [...all.flatMap((p) => everyPane(p).flatMap((pane) => pane.tabs)), ...pinned]) seen.set(tab.id, tab);
  return [...seen.values()];
}
