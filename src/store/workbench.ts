import { create } from 'zustand';
import { uid } from '@/lib/storage';

/**
 * The desktop app's workbench: the sidebar on the right with the files of the chat or project on
 * screen, file viewers, browsers and terminals, in panes that split side by side or one above the
 * other. A window preference, kept in the page's own storage rather than the synced settings.
 */

export type TabKind = 'files' | 'file' | 'browser' | 'terminal';

export type WorkbenchTab = {
  id: string;
  kind: TabKind;
  /** file: the file's URI. */
  uri?: string;
  /** browser: the page it was last on. */
  url?: string;
  /** terminal: the shell ("powershell", "cmd", "bash", ...), the folder it started in, and its session in the desktop host. */
  shell?: string;
  cwd?: string;
  session?: string;
  /** What the tab says, when not derived from the rest (a page's title, say). */
  title?: string;
};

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

export const WORKBENCH_WIDTH = 520;
export const WORKBENCH_MIN = 320;
export const WORKBENCH_MAX = 1400;

const KEY = 'clanker-workbench';
const storage = () => (typeof localStorage === 'undefined' ? null : localStorage);

const newPane = (tabs: WorkbenchTab[] = []): PaneNode => ({ type: 'pane', id: uid(), tabs, active: tabs[0]?.id ?? null });
const defaultRoot = (): LayoutNode => newPane([{ id: uid(), kind: 'files' }]);

type Saved = { open: boolean; width: number | null; root: LayoutNode };

function load(): Saved {
  try {
    const raw = storage()?.getItem(KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Saved;
      if (saved.root?.type) return saved;
    }
  } catch {
    // A broken save starts over.
  }
  return { open: false, width: null, root: defaultRoot() };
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

interface WorkbenchState {
  open: boolean;
  /** As dragged, or null for the default. */
  width: number | null;
  root: LayoutNode;
  /** The pane last clicked in: new tabs go there. */
  focused: string | null;
  /** Panes in the order they were last focused, latest first, for "open beside". */
  recent: string[];
  /**
   * Things over the window (menus, dialogs) that the browsers, which are native views drawn above
   * the page, would otherwise hide.
   */
  covers: number;
  toggle: () => void;
  setOpen: (open: boolean) => void;
  setWidth: (width: number | null, save?: boolean) => void;
  focus: (paneId: string) => void;
  /**
   * Opens a tab and shows the sidebar. In `pane` if given, else the focused pane. A Files tab, or a
   * file already open, is shown where it is instead of opened twice.
   */
  openTab: (tab: Omit<WorkbenchTab, 'id'>, pane?: string) => string;
  activate: (paneId: string, tabId: string) => void;
  /** Takes a tab away; a pane left empty in a split closes. Callers end its terminal or browser first. */
  removeTab: (tabId: string) => void;
  updateTab: (tabId: string, patch: Partial<WorkbenchTab>) => void;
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
    const { open, width, root } = get();
    try {
      storage()?.setItem(KEY, JSON.stringify({ open, width, root } satisfies Saved));
    } catch {
      // Storage full or off: the layout lasts until the window closes.
    }
  };
  const commit = (patch: Partial<WorkbenchState>, persist = true) => {
    set(patch);
    if (persist) save();
  };
  const targetPane = (pane?: string) => {
    const panes = panesOf(get().root);
    return panes.find((p) => p.id === pane) ?? panes.find((p) => p.id === get().focused) ?? panes[0];
  };

  return {
    open: saved.open,
    width: saved.width,
    root: saved.root,
    focused: panesOf(saved.root)[0]?.id ?? null,
    recent: [],
    covers: 0,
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
        .find(({ t }) => (tab.kind === 'files' && t.kind === 'files') || (tab.kind === 'file' && t.kind === 'file' && t.uri === tab.uri));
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
          // Beside the active tab, as browsers open a new tab.
          const at = p.tabs.findIndex((t) => t.id === p.active);
          const tabs = [...p.tabs];
          tabs.splice(at < 0 ? tabs.length : at + 1, 0, created);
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
      commit({ root: replacePane(root, pane.id, closes ? null : next) ?? defaultRoot() });
      if (closes && get().focused === pane.id) set({ focused: panesOf(get().root)[0]?.id ?? null });
    },
    updateTab: (tabId, patch) => {
      const root = mapPanes(get().root, (p) =>
        p.tabs.some((t) => t.id === tabId) ? { ...p, tabs: p.tabs.map((t) => (t.id === tabId ? { ...t, ...patch } : t)) } : p
      );
      commit({ root });
    },
    split: (paneId, dir, tab) => {
      const pane = panesOf(get().root).find((p) => p.id === paneId);
      if (!pane) return paneId;
      const fresh = newPane(tab ? [{ ...tab, id: uid() }] : []);
      const node: SplitNode = { type: 'split', id: uid(), dir, ratio: 0.5, a: pane, b: fresh };
      commit({ open: true, root: replacePane(get().root, paneId, node) ?? node });
      get().focus(fresh.id);
      return fresh.id;
    },
    removePane: (paneId) => {
      const root = get().root;
      if (root.type === 'pane') return;
      commit({ root: replacePane(root, paneId, null) ?? defaultRoot() });
      if (get().focused === paneId) set({ focused: panesOf(get().root)[0]?.id ?? null });
    },
    setRatio: (splitId, ratio, persist) => commit({ root: setRatioIn(get().root, splitId, Math.min(0.9, Math.max(0.1, ratio))) }, !!persist),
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
