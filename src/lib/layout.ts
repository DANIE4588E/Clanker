import { router, useNavigationContainerRef, type Href } from 'expo-router';
import { useCallback } from 'react';
import { Platform, useWindowDimensions } from 'react-native';

/** Window width from which the desktop app keeps the sidebar open beside the chat. */
export const WIDE_MIN_WIDTH = 900;
/** Widest the chat column grows to on a desktop, for comfortable line lengths. */
export const CHAT_COLUMN_MAX = 860;
/**
 * How far an iPhone's floating controls sit from the foot of the screen, given its bottom inset: into
 * the home indicator's strip, about as far from the bottom edge as they are from the sides.
 */
export const floatingGap = (inset: number) => Math.max(inset - 16, 12);
/** The section panel's width until it's dragged, and how far a drag may take it. */
export const PANEL_WIDTH = 280;
export const PANEL_MIN = 200;
export const PANEL_MAX = 520;
/** The narrowest the screens beside the panel get from widening it. */
export const MAIN_MIN = 480;
/** Widest a desktop page (Plugins, Skills, Library) grows to. */
export const PAGE_MAX = 1080;

/**
 * The most a popup takes of a wide window, where it would otherwise stretch across it: an alert or
 * small form, a bottom sheet, and a page that phones show full screen (opened as a dialog instead).
 */
export const DIALOG_MAX = 440;
export const SHEET_MAX = 560;
export const PAGE_DIALOG_WIDTH = 640;
export const PAGE_DIALOG_HEIGHT = 780;

/**
 * Pages that slide up over the app on a phone. A desktop window shows them as dialogs over the
 * dimmed window instead, so they don't fill it.
 */
export const DIALOG_ROUTES = ['settings/backend', 'settings/endpoint', 'settings/subscription', 'skills/install', 'plugins/connect', 'projects/edit', 'schedules/edit', 'agent/edit'];
export const isDialogPath = (path: string) => DIALOG_ROUTES.includes(path.replace(/^\//, ''));

/** The swarm board's column when it is docked beside the chat, and the window it needs for that. */
export const SWARM_PANEL_WIDTH = 420;
export const SWARM_DOCK_MIN_WIDTH = 1280;

/**
 * How wide the docked swarm board may be, or 0 when the window is too narrow to keep the chat
 * readable beside it — there the board shows as a popup instead.
 */
export function useSwarmDockWidth() {
  const { width } = useWindowDimensions();
  return Platform.OS === 'web' && width >= SWARM_DOCK_MIN_WIDTH ? Math.min(SWARM_PANEL_WIDTH, Math.round(width * 0.34)) : 0;
}

/**
 * Whether to lay out for a desktop window: sidebar always shown, chat in a centred column. Only in
 * the desktop app (web); phones and tablets keep the drawer.
 */
export function useWideLayout() {
  const { width } = useWindowDimensions();
  return Platform.OS === 'web' && width >= WIDE_MIN_WIDTH;
}

/**
 * How far in from each side a bottom sheet sits: on a desktop it keeps to a centred column rather
 * than spanning the window; elsewhere it spans the screen.
 */
export function useSheetInset() {
  const { width } = useWindowDimensions();
  return Platform.OS === 'web' && width >= WIDE_MIN_WIDTH ? Math.round((width - SHEET_MAX) / 2) : 0;
}

type StackState = {
  index?: number;
  routeNames?: readonly string[];
  routes: readonly { name: string; state?: StackState }[];
};

/**
 * The app's own stack. SDK 58 has a synthetic __root stack above our layout, whose single route
 * isn't the active page. Routes after `index` are ones built ahead of time (see TabPreload).
 */
export function appStack(root: StackState | undefined): StackState | undefined {
  let state = root;
  while (state && !state.routeNames?.includes('(drawer)') && !state.routes.some((r) => r.name === '(drawer)')) {
    state = state.routes[state.index ?? state.routes.length - 1]?.state;
  }
  return state;
}

/**
 * Opens a desktop section above the last chat, keeping that screen (and its project layers)
 * mounted. Switching sections replaces only the pages above it, so returning shows the same
 * conversation. Explicitly choosing a chat or starting a new one instead resets to the drawer.
 */
export function useOpenSection() {
  const navigation = useNavigationContainerRef();
  return useCallback((href: Href, { resetChat = false }: { resetChat?: boolean } = {}) => {
    const state = appStack(navigation.getRootState());
    const routes = state?.routes ?? [];
    const index = state?.index ?? routes.length - 1;
    let chatIndex = 0;
    if (!resetChat) {
      for (let i = index; i >= 0; i--) {
        if (routes[i]?.name === 'projects/chat' || routes[i]?.name === '(drawer)') {
          chatIndex = i;
          break;
        }
      }
    }
    const count = index - chatIndex;
    if (count > 0) router.dismiss(count);
    if (href !== '/') router.push(href);
  }, [navigation]);
}
