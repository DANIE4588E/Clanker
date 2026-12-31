import { Easing, makeMutable, withTiming, type SharedValue } from 'react-native-reanimated';
import type { TabId } from '@/lib/navLayout';

/**
 * How the tab bar moves from one tab to the next. Every tab page draws a bar of its own (see
 * TabFrame), so what moves is kept here for all of them: the highlight sets off on the bar that was
 * tapped and carries on, mid-way, on the bar of the page that opens. It runs on the UI thread and
 * starts before the navigation, so a tap answers at once however long the page takes.
 */

const EASE = Easing.bezier(0.2, 0.8, 0.2, 1);
const GLIDE = { duration: 280, easing: EASE };
const ENTER = { duration: 220, easing: EASE };
/** The page itself stays when only its chat changes (Home and the Agent), so the old one fades first. */
const LEAVE = { duration: 90 };
/** Long after any page has opened: a tap that led nowhere is put back. */
const GIVE_UP_MS = 1500;

/** Where the highlight is, counted in tabs from the bar's left. */
export const highlight = makeMutable(0);
/** Which side a page comes in from: 1 the right, -1 the left. */
export const side = makeMutable(1);

/** How far in each tab's page is: 0 unseen, 1 in place. By the page, so `home` has the Agent's chat too. */
const pages = new Map<TabId, SharedValue<number>>();

/** The tab tapped, until its page is on screen. */
let going: { id: TabId; page: TabId } | null = null;
/** Where the highlight rests or is heading; null until a bar has been drawn. */
let heading: number | null = null;
/** The tab last on screen, and its page; none for a page inside a section, which doesn't come in as a tab does. */
let shown: { index: number; page?: TabId } | null = null;
let giveUp: ReturnType<typeof setTimeout> | undefined;

function glide(index: number) {
  if (heading === index) return;
  highlight.set(heading === null ? index : withTiming(index, GLIDE));
  heading = index;
}

/** A page starts unseen when it's built for a tap, rather than showing for a frame before it comes in. */
export const startOf = (page: TabId) => (going?.page === page ? 0 : 1);

export function addPage(page: TabId, enter: SharedValue<number>) {
  pages.set(page, enter);
  // The bar in it can have said it has arrived before it got here: its effects run first.
  if (going?.page !== page && enter.get() < 1) enter.set(withTiming(1, ENTER));
  return () => {
    if (pages.get(page) === enter) pages.delete(page);
  };
}

export const goingTo = () => going?.id;

/** A tab was tapped: the highlight sets off, and `open` runs once that's under way. */
export function setOff(to: { id: TabId; index: number; page: TabId }, from: { index: number; page?: TabId }, open: () => void) {
  const target = { id: to.id, page: to.page };
  going = target;
  side.set(to.index < from.index ? -1 : 1);
  glide(to.index);
  pages.get(to.page)?.set(to.page === from.page ? withTiming(0, LEAVE) : 0);
  clearTimeout(giveUp);
  giveUp = setTimeout(() => {
    going = null;
    pages.get(to.page)?.set(1);
    if (shown) glide(shown.index);
  }, GIVE_UP_MS);
  // The frame that starts the highlight goes out first: opening a page holds the JS thread.
  requestAnimationFrame(() =>
    setTimeout(() => {
      // Another tab was tapped meanwhile.
      if (going === target) open();
    }, 0)
  );
}

/** Back on the tab that's still on screen, before the one tapped had opened. */
export function stay(index: number, page?: TabId) {
  going = null;
  clearTimeout(giveUp);
  glide(index);
  if (page) pages.get(page)?.set(withTiming(1, ENTER));
}

/** A tab's page is on screen, by a tap or any other way (back, the sidebar). */
export function arrive(id: TabId, index: number, page?: TabId) {
  // On the way to another: Home's screen can pass through its last chat before the Agent's.
  if (going && going.id !== id) return;
  shown = { index, page };
  stay(index, page);
}
