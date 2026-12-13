// A wheel line in pixels, for browsers that report wheel deltas in lines (Firefox).
const LINE = 16;
// The share of the other axis a mostly sideways (or mostly vertical) scroll may carry before it
// counts: a trackpad swipe across a table wobbles up and down a little, and shouldn't drag the chat.
const RAIL = 0.5;

const scrolls = (overflow: string) => overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay';

/** The innermost element from `from` up to (not including) `root` that can still scroll `delta` along the axis. */
function scrollerFor(from: Element | null, root: HTMLElement, delta: number, horizontal: boolean): HTMLElement | null {
  for (let el = from; el && el !== root; el = el.parentElement) {
    if (!(el instanceof HTMLElement)) continue;
    const size = horizontal ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
    if (size < 1) continue;
    const style = getComputedStyle(el);
    if (!scrolls(horizontal ? style.overflowX : style.overflowY)) continue;
    const at = horizontal ? el.scrollLeft : el.scrollTop;
    if (delta < 0 ? at > 0 : at < size - 1) return el;
  }
  return null;
}

/**
 * Wheel scrolling for an inverted list on the web, in place of react-native-web's. The list is
 * flipped upside down with a transform, so the browser's own wheel scrolling would run backwards
 * and react-native-web takes over every wheel event. Its handler drops sideways scrolls, so tables
 * and code inside the list couldn't be scrolled sideways, and with the pointer on the list itself
 * (the margins beside centred messages, the scrollbar) it scrolled the wrong way.
 *
 * Here each axis goes to the innermost scroller under the pointer that can still move that way,
 * and what's left of a vertical scroll moves the list, reversed. Returns the detach function.
 */
export function attachInvertedWheel(list: HTMLElement): () => void {
  const onWheel = (e: WheelEvent) => {
    const unit = e.deltaMode === 1 ? LINE : e.deltaMode === 2 ? list.clientHeight : 1;
    let dx = e.deltaX * unit;
    let dy = e.deltaY * unit;
    // Shift turns a mouse wheel sideways; most browsers already swap the deltas for it.
    if (e.shiftKey && dx === 0) [dx, dy] = [dy, 0];
    if (Math.abs(dy) < Math.abs(dx) * RAIL) dy = 0;
    else if (Math.abs(dx) < Math.abs(dy) * RAIL) dx = 0;

    const target = e.target instanceof Element ? e.target : null;
    if (dx) {
      const el = scrollerFor(target, list, dx, true);
      if (el) el.scrollLeft += dx;
    }
    if (dy) {
      // Messages are flipped back upright inside the list, so a scroller in one runs the normal way.
      const el = scrollerFor(target, list, dy, false);
      if (el) el.scrollTop += dy;
      else list.scrollTop -= dy;
    }
    e.preventDefault();
    // Keeps react-native-web's own handler, on this same element, from scrolling as well.
    e.stopImmediatePropagation();
  };
  // Capturing, so it runs before react-native-web's handler wherever in the list the wheel turns.
  list.addEventListener('wheel', onWheel, { capture: true, passive: false });
  return () => list.removeEventListener('wheel', onWheel, { capture: true });
}
