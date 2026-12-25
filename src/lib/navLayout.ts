/**
 * Where the app's sections sit: on a phone's tab bar, in the sidebar, or only on the More page.
 * Plain functions, so the dragging and the pinning can be tested without a screen.
 */

export const FEATURE_IDS = ['agent', 'projects', 'schedules', 'workflows', 'library', 'skills', 'plugins', 'usage'] as const;
export type FeatureId = (typeof FEATURE_IDS)[number];
/** What a tab can be. Home (the chat) and More are always on the bar; they only move along it. */
export type TabId = 'home' | 'more' | FeatureId;

/** The most the bar holds, Home and More included, so its icons stay easy to hit. */
export const MAX_TABS = 6;

export const DEFAULT_TABS: TabId[] = ['home', 'agent', 'projects', 'more'];
/** Agent and Projects have always had a row of their own in the sidebar; the rest starts out under More. */
export const DEFAULT_SIDEBAR: FeatureId[] = ['agent', 'projects'];

export const isFeature = (id: unknown): id is FeatureId => (FEATURE_IDS as readonly unknown[]).includes(id);

const unique = <T,>(list: T[]) => [...new Set(list)];
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** A saved bar, minus what this version doesn't know, with Home and More put back if they're missing. */
export function cleanTabs(saved: unknown): TabId[] {
  if (!Array.isArray(saved)) return DEFAULT_TABS;
  let tabs = unique(saved.filter((id): id is TabId => id === 'home' || id === 'more' || isFeature(id)));
  if (!tabs.includes('home')) tabs = ['home', ...tabs];
  if (!tabs.includes('more')) tabs = [...tabs, 'more'];
  // One too many: features go from the end, never Home or More.
  while (tabs.length > MAX_TABS) tabs.splice(tabs.findLastIndex(isFeature), 1);
  return tabs;
}

export const cleanSidebar = (saved: unknown): FeatureId[] => (Array.isArray(saved) ? unique(saved.filter(isFeature)) : DEFAULT_SIDEBAR);

/** Every feature in the More page's order; ones a saved order doesn't have yet go at the end. */
export const cleanOrder = (saved: unknown): FeatureId[] => unique([...listOf(saved).filter(isFeature), ...FEATURE_IDS]);

/** What the bar holds and what a phone's More page shows: a feature is on one or the other. */
export type Arrangement = { tabs: TabId[]; more: FeatureId[] };

export const arrangementOf = (tabs: TabId[], order: FeatureId[]): Arrangement => ({ tabs, more: order.filter((id) => !tabs.includes(id)) });

/** The full order after the shown tiles were rearranged: hidden ones keep their places among them. */
export function reorder(order: FeatureId[], shown: FeatureId[]): FeatureId[] {
  const queue = [...shown];
  const next = order.map((id) => (shown.includes(id) ? queue.shift()! : id));
  return unique([...next, ...queue]);
}

/**
 * What to draw while one may be held, and where each goes (-1: nowhere, it's hidden). The list keeps
 * the order it had before the drag and only the places change: a browser drops a touch when the
 * element under it moves in the page or leaves it.
 */
export const drawn = <T extends TabId>(saved: T[], now: T[]) => unique([...saved, ...now]).map((id) => ({ id, index: now.indexOf(id) }));

export type Place = { zone: 'tabs' | 'more'; index: number };

const insert = <T,>(list: T[], item: T, index: number) => {
  const rest = list.filter((x) => x !== item);
  rest.splice(Math.max(0, Math.min(index, rest.length)), 0, item);
  return rest;
};

/** `id` can't go on the bar: there's no room, and it isn't there already. */
export const barFull = (tabs: TabId[], id: TabId) => !tabs.includes(id) && tabs.length >= MAX_TABS;

/** Moves one to a place. A move that isn't allowed (More into itself, a full bar) changes nothing. */
export function move(at: Arrangement, id: TabId, to: Place): Arrangement {
  if (to.zone === 'tabs') {
    if (barFull(at.tabs, id)) return at;
    return { tabs: insert(at.tabs, id, to.index), more: at.more.filter((x) => x !== id) };
  }
  if (!isFeature(id)) return at;
  return { tabs: at.tabs.filter((x) => x !== id), more: insert(at.more, id, to.index) };
}

export const sameArrangement = (a: Arrangement, b: Arrangement) => a.tabs.join() === b.tabs.join() && a.more.join() === b.more.join();

/** Where tabs and tiles are drawn, in the frame that holds the page and the bar. */
export type Geometry = {
  width: number;
  height: number;
  /** The bar's height, the system bar's space under it included. */
  bar: number;
  /** The first row of tiles' top as scrolled, for a frame with the More page in it. */
  grid?: number;
};

export const GRID = { side: 20, gap: 14, tile: 104 } as const;
const BAR_SIDE = 12;
/** How far above the bar still counts as on it, as a fingertip hides what it's over. */
const BAR_REACH = 18;

/** Rounded down, or two tiles and the gap could come out a hair wider than the row. */
export const tileWidth = (width: number) => Math.floor((width - GRID.side * 2 - GRID.gap) / 2);

/** The place a finger at `x`, `y` is over, given how many each holds. */
export function placeAt(x: number, y: number, g: Geometry, at: Arrangement, id: TabId): Place {
  if (g.grid === undefined || y >= g.height - g.bar - BAR_REACH) {
    const count = at.tabs.length + (at.tabs.includes(id) ? 0 : 1);
    const slot = (g.width - BAR_SIDE * 2) / count;
    return { zone: 'tabs', index: clamp(Math.floor((x - BAR_SIDE) / slot), 0, count - 1) };
  }
  const row = Math.max(0, Math.floor((y - g.grid + GRID.gap / 2) / (GRID.tile + GRID.gap)));
  const last = at.more.length - (isFeature(id) && at.more.includes(id) ? 1 : 0);
  return { zone: 'more', index: clamp(row * 2 + (x >= g.width / 2 ? 1 : 0), 0, last) };
}

const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max);

export type Spot = { id: TabId; zone: 'tabs' | 'more'; x: number; y: number; width: number; height: number };

/** The tab or tile a finger landed on, and its box; nothing between or beside them. */
export function spotAt(x: number, y: number, g: Geometry, at: Arrangement): Spot | null {
  if (y >= g.height - g.bar) {
    const width = (g.width - BAR_SIDE * 2) / at.tabs.length;
    const index = Math.floor((x - BAR_SIDE) / width);
    const id = at.tabs[index];
    return id ? { id, zone: 'tabs', x: BAR_SIDE + index * width, y: g.height - g.bar, width, height: BAR_HEIGHT } : null;
  }
  if (g.grid === undefined || y < g.grid) return null;
  const width = tileWidth(g.width);
  const row = Math.floor((y - g.grid) / (GRID.tile + GRID.gap));
  const column = x < g.width / 2 ? 0 : 1;
  const left = GRID.side + column * (width + GRID.gap);
  const top = g.grid + row * (GRID.tile + GRID.gap);
  if (x < left || x > left + width || y > top + GRID.tile) return null;
  const id = at.more[row * 2 + column];
  return id ? { id, zone: 'more', x: left, y: top, width, height: GRID.tile } : null;
}

/** The middle of where one is drawn, for a dropped one to settle on. */
export function centreOf(id: TabId, g: Geometry, at: Arrangement): { x: number; y: number } {
  const tab = at.tabs.indexOf(id);
  if (tab >= 0) {
    return { x: BAR_SIDE + ((g.width - BAR_SIDE * 2) / at.tabs.length) * (tab + 0.5), y: g.height - g.bar + BAR_HEIGHT / 2 };
  }
  const index = Math.max(0, at.more.indexOf(id as FeatureId));
  const width = tileWidth(g.width);
  return {
    x: GRID.side + (index % 2) * (width + GRID.gap) + width / 2,
    y: (g.grid ?? 0) + Math.floor(index / 2) * (GRID.tile + GRID.gap) + GRID.tile / 2,
  };
}

/** The bar's own height, and its padding at each side. */
export const BAR_HEIGHT = 58;
export const BAR_PADDING = BAR_SIDE;
