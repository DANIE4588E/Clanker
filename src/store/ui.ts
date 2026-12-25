import { create } from 'zustand';
import type { AttachmentPart } from '@/lib/providers';
import { uid } from '@/lib/storage';

/** Something for the main chat screen's box, from another screen (the Library, say). */
export type ComposerSeed = {
  attachments: AttachmentPart[];
  text?: string;
  /** Sends it at once, as a new chat, rather than leaving it in the box. */
  send?: boolean;
};

/** Which chat is on screen, or what the chat about to be started will be. */
type ChatView = {
  /** Conversation shown on the chat screen; null is the "new chat" state. */
  currentId: string | null;
  /** Memory is turned off for the chat about to be started (a temporary chat). */
  newChatMemoryOff: boolean;
  /** The project the chat about to be started goes in, if any. */
  newChatProjectId: string | null;
};

interface UIState extends ChatView {
  /** Chat in the focused screen, with the sidebar closed. */
  visibleChatId: string | null;
  /** Effort slider panel is up; the drawer swipe is disabled while it is. */
  effortOpen: boolean;
  /**
   * A finger is on an interactive web preview in a chat: the chat doesn't scroll and the drawer
   * doesn't open, so the page gets the drag (a game, a slider).
   */
  webTouch: boolean;
  setWebTouch: (on: boolean) => void;
  /**
   * A finger is on a sideways scroller (code, a table, chips): the drawer doesn't open, so the
   * swipe scrolls the content instead, whichever gesture would have won the race otherwise.
   */
  hScrollTouch: boolean;
  setHScrollTouch: (on: boolean) => void;
  /** The sidebar drawer is open on a phone: the workbench swipe waits till it shuts. */
  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
  /** Counts up as the More page's search is pressed: the sidebar opens with the cursor in its search. */
  searchAsked: number;
  searchSidebar: () => void;
  /**
   * Whether each chat's swarm board is docked beside it: 'on' shows the column, 'off' hides it. A
   * chat left out follows Settings › Agent › Megaswarm, which is the usual case.
   */
  swarmDock: Record<string, 'on' | 'off'>;
  setSwarmDock: (chatId: string, dock: 'on' | 'off' | null) => void;
  /**
   * Screens pushed over the main chat screen (a project page, a project's chat) each show their
   * own chat view. Each layer keeps the view beneath it, put back when the layer is popped.
   */
  layers: { token: string; beneath: ChatView }[];
  /** Waiting for the main chat screen to take it into its box; it clears it once taken. */
  seed: ComposerSeed | null;
  /** Starts a new chat on the main screen with `seed` in the box (or sent). */
  startWith: (seed: ComposerSeed) => void;
  open: (id: string | null) => void;
  /**
   * Opens `id` (null: a new chat outside any project) on the main chat screen while the screens
   * over it are being dismissed: it's also the view their layers put back as they unmount, which
   * would otherwise be whatever the main screen showed before they opened.
   */
  openMain: (id: string | null) => void;
  /** A new chat was just started on the main screen, which puts the cursor in its box once it's in front. */
  focusNewChat: boolean;
  /** Shows the "new chat" state for a chat in the project. */
  openNewInProject: (projectId: string) => void;
  setEffortOpen: (open: boolean) => void;
  setNewChatMemoryOff: (off: boolean) => void;
  /** Shows `view` until the returned token is popped. */
  pushLayer: (view: ChatView) => string;
  /** Takes a layer away, in any order: an inner layer's view beneath passes to the one above it. */
  popLayer: (token: string) => void;
  /** The desktop's section panel is folded away, leaving the icon rail; kept across launches. */
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  /** The section panel's width as dragged, or null for the default; kept across launches. */
  sidebarWidth: number | null;
  /** Saves it for the next launch only when `save` is set, so a drag writes once, on release. */
  setSidebarWidth: (width: number | null, save?: boolean) => void;
  /** The desktop chat panel's Projects section is folded away; kept across launches. */
  projectsFolded: boolean;
  toggleProjectsFolded: () => void;
  /** The desktop chat panel's Recents section is folded away; kept across launches. */
  recentsFolded: boolean;
  toggleRecentsFolded: () => void;
  /** The desktop chat panel's Schedules section is folded away; kept across launches. */
  schedulesFolded: boolean;
  toggleSchedulesFolded: () => void;
  /** Projects whose chats the desktop chat panel lists under them, until the app closes. */
  expandedProjects: Record<string, true>;
  setProjectExpanded: (id: string, expanded: boolean) => void;
}

// The desktop app's sidebar state lives in the page's own storage: it's a window preference, not
// part of the synced settings.
const SIDEBAR_KEY = 'clanker-sidebar-collapsed';
const SIDEBAR_WIDTH_KEY = 'clanker-sidebar-width';
const PROJECTS_FOLDED_KEY = 'clanker-projects-folded';
const RECENTS_FOLDED_KEY = 'clanker-recents-folded';
const SCHEDULES_FOLDED_KEY = 'clanker-schedules-folded';
const webStorage = () => (typeof localStorage === 'undefined' ? null : localStorage);

const viewOf = ({ currentId, newChatMemoryOff, newChatProjectId }: ChatView): ChatView => ({
  currentId,
  newChatMemoryOff,
  newChatProjectId,
});

/** The main chat screen's own view, whatever screens are over it. */
export const mainView = (s: Pick<UIState, 'layers' | keyof ChatView>): ChatView => (s.layers.length ? s.layers[0].beneath : s);

export const useUI = create<UIState>()((set, get) => ({
  currentId: null,
  visibleChatId: null,
  effortOpen: false,
  webTouch: false,
  setWebTouch: (webTouch) => set({ webTouch }),
  hScrollTouch: false,
  setHScrollTouch: (hScrollTouch) => set({ hScrollTouch }),
  drawerOpen: false,
  setDrawerOpen: (drawerOpen) => set({ drawerOpen }),
  searchAsked: 0,
  searchSidebar: () => set((s) => ({ drawerOpen: true, searchAsked: s.searchAsked + 1 })),
  swarmDock: {},
  setSwarmDock: (chatId, dock) =>
    set((s) => {
      const swarmDock = { ...s.swarmDock };
      if (dock === null) delete swarmDock[chatId];
      else swarmDock[chatId] = dock;
      return { swarmDock };
    }),
  newChatMemoryOff: false,
  newChatProjectId: null,
  layers: [],
  seed: null,
  focusNewChat: false,
  sidebarCollapsed: webStorage()?.getItem(SIDEBAR_KEY) === '1',
  toggleSidebar: () => {
    const sidebarCollapsed = !get().sidebarCollapsed;
    try {
      webStorage()?.setItem(SIDEBAR_KEY, sidebarCollapsed ? '1' : '0');
    } catch {}
    set({ sidebarCollapsed });
  },
  sidebarWidth: Number(webStorage()?.getItem(SIDEBAR_WIDTH_KEY)) || null,
  setSidebarWidth: (sidebarWidth, save) => {
    if (save) {
      try {
        if (sidebarWidth === null) webStorage()?.removeItem(SIDEBAR_WIDTH_KEY);
        else webStorage()?.setItem(SIDEBAR_WIDTH_KEY, String(Math.round(sidebarWidth)));
      } catch {}
    }
    set({ sidebarWidth });
  },
  projectsFolded: webStorage()?.getItem(PROJECTS_FOLDED_KEY) === '1',
  toggleProjectsFolded: () => {
    const projectsFolded = !get().projectsFolded;
    try {
      webStorage()?.setItem(PROJECTS_FOLDED_KEY, projectsFolded ? '1' : '0');
    } catch {}
    set({ projectsFolded });
  },
  recentsFolded: webStorage()?.getItem(RECENTS_FOLDED_KEY) === '1',
  toggleRecentsFolded: () => {
    const recentsFolded = !get().recentsFolded;
    try {
      webStorage()?.setItem(RECENTS_FOLDED_KEY, recentsFolded ? '1' : '0');
    } catch {}
    set({ recentsFolded });
  },
  schedulesFolded: webStorage()?.getItem(SCHEDULES_FOLDED_KEY) === '1',
  toggleSchedulesFolded: () => {
    const schedulesFolded = !get().schedulesFolded;
    try {
      webStorage()?.setItem(SCHEDULES_FOLDED_KEY, schedulesFolded ? '1' : '0');
    } catch {}
    set({ schedulesFolded });
  },
  expandedProjects: {},
  setProjectExpanded: (id, expanded) =>
    set((s) => {
      const { [id]: _, ...rest } = s.expandedProjects;
      return { expandedProjects: expanded ? { ...rest, [id]: true } : rest };
    }),
  startWith: (seed) => set({ currentId: null, effortOpen: false, newChatMemoryOff: false, newChatProjectId: null, seed }),
  open: (currentId) => set({ currentId, focusNewChat: false, effortOpen: false, newChatMemoryOff: false, newChatProjectId: null }),
  openMain: (currentId) => {
    const view: ChatView = { currentId, newChatMemoryOff: false, newChatProjectId: null };
    // The bottom layer's view beneath is the one left once every layer is popped, in any order.
    set(({ layers }) => ({
      ...view,
      focusNewChat: currentId === null,
      effortOpen: false,
      layers: layers.length ? [{ ...layers[0], beneath: view }, ...layers.slice(1)] : layers,
    }));
  },
  openNewInProject: (newChatProjectId) =>
    set({ currentId: null, effortOpen: false, newChatMemoryOff: false, newChatProjectId }),
  setEffortOpen: (effortOpen) => set({ effortOpen }),
  setNewChatMemoryOff: (newChatMemoryOff) => set({ newChatMemoryOff }),
  pushLayer: (view) => {
    const token = uid();
    set((s) => ({ ...view, effortOpen: false, layers: [...s.layers, { token, beneath: viewOf(s) }] }));
    return token;
  },
  popLayer: (token) => {
    const { layers } = get();
    const index = layers.findIndex((l) => l.token === token);
    if (index < 0) return;
    if (index === layers.length - 1) {
      set({ ...layers[index].beneath, effortOpen: false, layers: layers.slice(0, -1) });
      return;
    }
    // Popped from under another layer: that one will now restore what this one would have.
    const next = layers.map((l, i) => (i === index + 1 ? { ...l, beneath: layers[index].beneath } : l));
    set({ layers: next.filter((_, i) => i !== index) });
  },
}));
