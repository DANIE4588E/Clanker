import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Platform } from 'react-native';

// The desktop app, with a mouse and keyboard to move through a list.
const WEB = Platform.OS === 'web';
// Scrolling the list under a still pointer reads as a hover; for this long after a key moves the
// mark it's taken for the list moving, and ignored (as in MentionMenu).
const KEY_HOVER_GRACE = 250;
/** Room kept above and below a row scrolled into view, enough to show its section's name. */
const EDGE = 32;
const CONTROLS = 'button, a, [role="button"], [role="radio"], [role="menuitem"], [tabindex="0"]';

type Options<T> = {
  /** The list is on screen and takes the keys. */
  active: boolean;
  items: T[];
  onPick: (item: T) => void;
  /** What's typed in the list's search box: a new search marks its first match. */
  query?: string;
  scroller: RefObject<{ getScrollableNode?: () => unknown } | null>;
  /** What holds the list's own buttons: Enter on one of them that has the focus still presses it. */
  container: RefObject<unknown>;
  /** How much of the list's foot is covered or off screen. */
  hiddenBottom?: number;
};

/**
 * The up and down arrows and Enter for a list to pick one from, on the desktop: one row is marked,
 * the current choice to begin with, then the one under the pointer or moved to with the arrows, and
 * Enter picks it. The keys are caught wherever the focus is, so they work with the cursor still in
 * the message box. On a phone nothing is marked.
 */
export function useChoiceKeys<T extends { key: string; selected: boolean }>({ active, items, onPick, query = '', scroller, container, hiddenBottom = 0 }: Options<T>) {
  const [mark, setMark] = useState<{ key: string; query: string; byKey: boolean } | null>(null);
  // Each opening starts on the current choice.
  if (!active && mark) setMark(null);
  const at = mark?.query === query ? items.findIndex((item) => item.key === mark.key) : -1;
  const first = query.trim() ? 0 : Math.max(0, items.findIndex((item) => item.selected));
  const marked = WEB && active && items.length ? (at >= 0 ? at : first) : -1;
  const byKey = at >= 0 && !!mark?.byKey;
  const keyHold = useRef<ReturnType<typeof setTimeout> | null>(null);

  useLayoutEffect(() => {
    if (!WEB || !active) return;
    const onKey = (e: KeyboardEvent) => {
      // Alt with an arrow reorders the Models window's rows.
      if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (step) {
        if (keyHold.current) clearTimeout(keyHold.current);
        keyHold.current = setTimeout(() => (keyHold.current = null), KEY_HOVER_GRACE);
        const next = items[(marked + step + items.length) % items.length];
        if (next) setMark({ key: next.key, query, byKey: true });
      } else if (e.key === 'Enter') {
        const target = e.target as HTMLElement | null;
        const onControl =
          !byKey && target?.tagName !== 'INPUT' && !!target?.closest?.(CONTROLS) && !!(container.current as HTMLElement | null)?.contains(target);
        if (onControl) return;
        // Held down from opening the list, it isn't a choice yet.
        if (!e.repeat && items[marked]) onPick(items[marked]);
      } else {
        // Tab moves the focus on, and Enter is then for what it lands on.
        if (e.key === 'Tab' && mark?.byKey) setMark({ ...mark, byKey: false });
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [active, items, marked, mark, byKey, query, onPick, container]);

  const reveal = () => {
    const list = scroller.current?.getScrollableNode?.() as HTMLElement | undefined;
    const row = list?.querySelector<HTMLElement>(`[data-choice="${marked}"]`);
    if (!list || !row) return;
    if (marked === 0) {
      list.scrollTop = 0;
      return;
    }
    // Measured on screen, where a card still growing in is drawn smaller than it is.
    const box = list.getBoundingClientRect();
    const scale = box.height / list.offsetHeight || 1;
    const place = row.getBoundingClientRect();
    const top = (place.top - box.top) / scale - EDGE;
    const bottom = (place.bottom - box.top) / scale + EDGE - (list.clientHeight - hiddenBottom);
    if (top < 0) list.scrollTop += top;
    else if (bottom > 0) list.scrollTop += bottom;
  };
  const latest = useRef(reveal);
  useLayoutEffect(() => {
    latest.current = reveal;
  });
  useEffect(() => {
    if (byKey) latest.current();
  }, [marked, byKey]);
  // Opened, it shows the current choice, once the list has been laid out.
  useEffect(() => {
    if (!WEB || !active) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => latest.current());
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);

  const hover = (index: number) => {
    const item = items[index];
    if (keyHold.current || !item || index === marked) return;
    setMark({ key: item.key, query, byKey: false });
  };

  return {
    /** The marked row's place in `items`, or -1. */
    marked,
    /** What a row's view takes, so the pointer marks it and it can be scrolled to. */
    rowProps: (index: number) => (WEB ? ({ dataSet: { choice: index }, onPointerMove: () => hover(index) } as object) : undefined),
  };
}
