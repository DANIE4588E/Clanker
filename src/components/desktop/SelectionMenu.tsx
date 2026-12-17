import * as Clipboard from 'expo-clipboard';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type HostInstance, type ViewStyle } from 'react-native';
import { MenuGlyph, type MenuIcon } from '@/components/ContextMenu';
import { askAbout } from '@/lib/ask';
import { useWideLayout } from '@/lib/layout';
import { popupRadius, useTheme } from '@/lib/theme';
import { isDesktop } from '@/platform/desktop';
import { dropFrameSelection, getFrameSelection, onFrameSelection, type FrameSelection } from '@/platform/web/frameSelection';
import { useSideChatId, useSideChats } from '@/store/sideChats';
import { useWorkbench } from '@/store/workbench';

/**
 * Text selected in the chat (or the side chat) gets a small toolbar over it in the desktop app, as
 * on a phone: Copy, Select all, Ask Clanker (quotes it in the chat's box) and Ask in side chat
 * (quotes it in the side chat's). Areas that offer it are marked with data-ask-scope, and the
 * messages in them with data-ask-message (see MessageList and SideChatTab). Text selected in a
 * widget there gets it too: the widget's iframe reports its selection (see platform/web/frameSelection).
 */
export function SelectionMenu() {
  if (!isDesktop()) return null;
  return <Toolbar />;
}

type Shown = {
  /** Where the toolbar points: the middle of the selection, above or below it. */
  x: number;
  top: number;
  bottom: number;
  /** The visible part of the area the selection is in, to keep the toolbar over it. */
  area: { top: number; bottom: number };
  scope: 'chat' | 'side';
  /** The selection is in a widget's page rather than in the chat's own text. */
  frame: FrameSelection | null;
};

const GAP = 8;
const MARGIN = 8;

const elementOf = (node: Node | null) => (node ? (node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element)) : null);

/** Where a selection whose box is `rect` shows inside `area`, or null when it's scrolled out of sight. */
function place(area: HTMLElement, rect: { left: number; top: number; right: number; bottom: number }, frame: FrameSelection | null): Shown | null {
  // The area's part on screen: inside a scroller, the scroller's box.
  let box = area.getBoundingClientRect();
  for (let el = area.parentElement; el; el = el.parentElement) {
    const overflow = getComputedStyle(el).overflowY;
    if (overflow === 'auto' || overflow === 'scroll') {
      box = el.getBoundingClientRect();
      break;
    }
  }
  const top = Math.max(rect.top, box.top);
  const bottom = Math.min(rect.bottom, box.bottom);
  // Scrolled out of sight.
  if (bottom < top) return null;
  const left = Math.max(rect.left, box.left);
  const right = Math.min(rect.right, box.right);
  return {
    x: (left + right) / 2,
    top,
    bottom,
    area: { top: box.top, bottom: box.bottom },
    scope: area.dataset.askScope === 'side' ? 'side' : 'chat',
    frame,
  };
}

/** The selection when it's text inside one area marked for the toolbar, with where it shows. */
function readSelection(): Shown | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount || !sel.toString().trim()) return null;
  const area = elementOf(sel.anchorNode)?.closest<HTMLElement>('[data-ask-scope]');
  const focus = elementOf(sel.focusNode);
  if (!area || !focus || !area.contains(focus)) return null;
  return place(area, sel.getRangeAt(0).getBoundingClientRect(), null);
}

/** Text selected in a widget's page in one of those areas (its iframe reports it), with where it shows. */
function readFrameSelection(): Shown | null {
  const sel = getFrameSelection();
  if (!sel || !sel.frame.isConnected) return null;
  const area = sel.frame.closest<HTMLElement>('[data-ask-scope]');
  if (!area) return null;
  // The page's coordinates start at the frame's content box.
  const f = sel.frame.getBoundingClientRect();
  const x = f.left + sel.frame.clientLeft;
  const y = f.top + sel.frame.clientTop;
  const r = sel.rect;
  // Clipped to the frame too: a page taller than its card is cut off.
  const rect = {
    left: Math.max(x + r.left, f.left),
    right: Math.min(x + r.right, f.right),
    top: Math.max(y + r.top, f.top),
    bottom: Math.min(y + r.bottom, f.bottom),
  };
  if (rect.bottom < rect.top) return null;
  return place(area, rect, sel);
}

/**
 * Chat areas belong to the mouse's own text selection. react-native-gesture-handler captures the
 * pointer on the element pressed (for its touch gestures: the list's pull for a new chat, the
 * sideways scrollers), and a captured pointer keeps the drag in that element, so a selection
 * couldn't leave the paragraph it began in. Its capture is refused there for a mouse; touch and
 * pen keep it. Returns the undo.
 */
function keepMouseSelection() {
  const proto = Element.prototype;
  const original = proto.setPointerCapture;
  const mice = new Set<number>();
  const note = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') mice.add(e.pointerId);
    else mice.delete(e.pointerId);
  };
  const patched = function (this: Element, pointerId: number) {
    if (mice.has(pointerId) && this.closest('[data-ask-scope]') && !this.closest('input, textarea, select, [role="slider"]')) return;
    return original.call(this, pointerId);
  };
  proto.setPointerCapture = patched;
  window.addEventListener('pointerdown', note, true);
  return () => {
    if (proto.setPointerCapture === patched) proto.setPointerCapture = original;
    window.removeEventListener('pointerdown', note, true);
  };
}

function Toolbar() {
  const { colors } = useTheme();
  const wide = useWideLayout();
  const sideChatId = useSideChatId();
  const [shown, setShown] = useState<Shown | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const box = useRef<HostInstance>(null);
  // For the listeners, which are added once.
  const shownRef = useRef(shown);
  useLayoutEffect(() => {
    shownRef.current = shown;
  }, [shown]);

  useEffect(() => keepMouseSelection(), []);

  useEffect(() => {
    const el = () => box.current as unknown as HTMLElement | null;
    let frame = 0;
    // Shown again from the chat's own selection, or (`inFrame`) from a widget's.
    const update = (inFrame = false) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setShown(inFrame ? readFrameSelection() : readSelection()));
    };
    const hide = () => {
      setShown(null);
      dropFrameSelection();
    };
    const onMouseDown = (e: MouseEvent) => {
      // A press on the toolbar keeps the selection it acts on; anywhere else starts afresh.
      if (el()?.contains(e.target as Node)) e.preventDefault();
      else hide();
    };
    const onMouseUp = (e: MouseEvent) => {
      if (!el()?.contains(e.target as Node)) update();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      // Extended with Shift and the arrows, or chosen with the keyboard after a click.
      if (e.shiftKey || e.key === 'Shift') update();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !shownRef.current) return;
      shownRef.current.frame?.clear();
      hide();
    };
    const onSelectionChange = () => {
      const shown = shownRef.current;
      if (shown && !shown.frame && window.getSelection()?.isCollapsed) hide();
    };
    // The selection moves with the chat; the toolbar follows it.
    const onScroll = () => {
      if (shownRef.current) update(!!shownRef.current.frame);
    };
    // A widget's page reports text selected in it, and when that ends.
    const offFrame = onFrameSelection(() => {
      if (getFrameSelection()) update(true);
      else if (shownRef.current?.frame) {
        cancelAnimationFrame(frame);
        setShown(null);
      }
    });
    document.addEventListener('mousedown', onMouseDown, true);
    document.addEventListener('mouseup', onMouseUp, true);
    document.addEventListener('keyup', onKeyUp, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('selectionchange', onSelectionChange);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', hide);
    return () => {
      cancelAnimationFrame(frame);
      offFrame();
      document.removeEventListener('mousedown', onMouseDown, true);
      document.removeEventListener('mouseup', onMouseUp, true);
      document.removeEventListener('keyup', onKeyUp, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('selectionchange', onSelectionChange);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', hide);
    };
  }, []);

  if (!shown) return null;

  const inFrame = shown.frame;
  const text = () => (inFrame ? inFrame.text : (window.getSelection()?.toString() ?? '')).trim();
  const done = () => {
    if (inFrame) inFrame.clear();
    else window.getSelection()?.removeAllRanges();
    setShown(null);
    dropFrameSelection();
  };
  const items: { label: string; icon: MenuIcon; onPress: () => void }[] = [
    {
      label: 'Copy',
      icon: { feather: 'copy' },
      onPress: () => {
        void Clipboard.setStringAsync(inFrame ? inFrame.text : (window.getSelection()?.toString() ?? ''));
        done();
      },
    },
    {
      label: 'Select all',
      icon: { mci: 'select-all' },
      onPress: () => {
        // In a widget, everything in its page; it reports the new selection.
        if (inFrame) {
          inFrame.selectAll();
          return;
        }
        const sel = window.getSelection();
        const start = elementOf(sel?.anchorNode ?? null);
        const area = start?.closest('[data-ask-scope]');
        const message = start?.closest('[data-ask-message]');
        if (!sel || !area) return;
        // The whole message first; again, everything in the chat that's shown.
        const range = document.createRange();
        range.selectNodeContents(message ?? area);
        if (message && range.toString().trim() === sel.toString().trim()) range.selectNodeContents(area);
        sel.removeAllRanges();
        sel.addRange(range);
        setShown(readSelection());
      },
    },
    {
      label: 'Ask Clanker',
      icon: { feather: 'corner-down-right' },
      onPress: () => {
        const quote = text();
        done();
        if (quote) askAbout(quote);
      },
    },
  ];
  // The side chat is in the workbench, beside a chat in a wide window.
  if (wide && sideChatId) {
    items.push({
      label: shown.scope === 'side' ? 'Ask again here' : 'Ask in side chat',
      icon: { feather: 'message-circle' },
      onPress: () => {
        const quote = text();
        done();
        if (!quote) return;
        useWorkbench.getState().openTab({ kind: 'side' });
        useSideChats.getState().addQuote(sideChatId, quote);
      },
    });
  }

  // Above the selection where there's room in the area, else below it, else over its top.
  const above = shown.top - GAP - size.h;
  const below = shown.bottom + GAP;
  const top =
    above >= shown.area.top + MARGIN ? above : below + size.h <= shown.area.bottom - MARGIN ? below : shown.top + MARGIN;
  const left = Math.min(Math.max(MARGIN, shown.x - size.w / 2), window.innerWidth - size.w - MARGIN);

  return (
    <View
      ref={box}
      onLayout={(e) => {
        const { width: w, height: h } = e.nativeEvent.layout;
        if (w !== size.w || h !== size.h) setSize({ w, h });
      }}
      accessibilityRole="toolbar"
      style={[
        styles.bar,
        { position: 'fixed', left, top, backgroundColor: colors.popover, borderColor: colors.popoverBorder } as unknown as ViewStyle,
        // Placed once measured.
        !size.w && styles.measuring,
      ]}
    >
      {items.map((item, i) => (
        <View key={item.label} style={styles.item}>
          {i > 0 && <View style={[styles.divider, { backgroundColor: colors.border }]} />}
          <Pressable
            onPress={item.onPress}
            accessibilityRole="button"
            style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [
              styles.button,
              (hovered || pressed) && { backgroundColor: colors.popoverHover },
            ]}
          >
            <MenuGlyph icon={item.icon} size={14} color={colors.textSecondary} />
            <Text selectable={false} numberOfLines={1} style={[styles.label, { color: colors.text }]}>
              {item.label}
            </Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    zIndex: 1000,
    flexDirection: 'row',
    alignItems: 'center',
    padding: 3,
    borderRadius: popupRadius.menu,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOpacity: 0.22,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
  },
  measuring: { opacity: 0 },
  item: { flexDirection: 'row', alignItems: 'center' },
  divider: { width: StyleSheet.hairlineWidth, height: 16, marginHorizontal: 2 },
  button: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 28, paddingHorizontal: 9, borderRadius: popupRadius.row },
  label: { fontSize: 13, fontWeight: '500' },
});
