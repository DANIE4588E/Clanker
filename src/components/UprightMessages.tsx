import { memo, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type Ref } from 'react';
import { ScrollView, View, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewInstance, type ScrollViewProps } from 'react-native';
import type { Message } from '@/store/chats';

/** Messages drawn as the chat opens, and added at a time above them. */
const BATCH = 6;
/** Older messages are added while fewer than this many screens of them are left above. */
const AHEAD = 1.5;
/** Back at the end with this many messages and screens above it, the older ones are let go again. */
const TRIM_COUNT = 40;
const TRIM_SCREENS = 6;

export type UprightMessagesHandle = {
  getScrollableNode: () => HTMLElement | null;
  /** Whether the chat goes on past the messages shown, so the bottom of the list isn't its end. */
  moreBelow: () => boolean;
  scrollToEnd: () => void;
  /** Jumps to a message, its top `viewOffset` under the top of the list, adding it first if it isn't there yet.
   *  At once: a smooth scroll would be cut short by messages added on the way. */
  scrollToIndex: (to: { index: number; viewOffset?: number }) => void;
};

type Props = Pick<ScrollViewProps, 'contentContainerStyle' | 'scrollEnabled' | 'onScroll' | 'onLayout'> & {
  ref?: Ref<UprightMessagesHandle>;
  data: Message[];
  /** Must be stable: a new one draws every message again. */
  renderItem: (message: Message) => ReactNode;
  footer?: ReactElement;
};

function scrollToMessage(el: HTMLElement | null, id: string, offset: number) {
  const cell = el?.querySelector(`[data-ask-message="${CSS.escape(id)}"]`);
  if (!el || !cell) return;
  el.scrollTop += cell.getBoundingClientRect().top - el.getBoundingClientRect().top - offset;
}

/**
 * The desktop's (web) message list: the chat's latest messages, with older ones added above as they're
 * scrolled to, or those around a message that was looked for. Not a FlatList, because react-native-web's only learns where an item is when its size
 * changes. Opened at the end of a long chat it took the scroll position for one near the start, and
 * went back and forth between the two without end.
 */
export function UprightMessages({ ref, data, renderItem, footer, onScroll, ...rest }: Props) {
  const scroller = useRef<ScrollViewInstance>(null);
  // The messages shown: from `from` up to `to`, or to the end of the chat (null), where a chat opens.
  const [shown, setShown] = useState<{ from: number; to: number | null }>(() => ({ from: Math.max(0, data.length - BATCH), to: null }));
  const end = Math.min(shown.to ?? data.length, data.length);
  // A chat cut short (an edit, another version) still shows its last messages.
  const start = Math.min(shown.from, Math.max(0, end - BATCH));
  const more = end < data.length;
  // The message being read and where it was on screen, to put it back there once the others change.
  const keep = useRef<{ cell: Element; top: number } | null>(null);
  // Where to go once the messages there are in: one of them, or the end.
  const target = useRef<{ id: string; offset: number } | 'end' | null>(null);
  const node = () => (scroller.current?.getScrollableNode() ?? null) as HTMLElement | null;

  const show = useCallback((from: number, to: number | null) => {
    const el = node();
    const middle = el ? el.getBoundingClientRect().top + el.clientHeight / 2 : 0;
    const cells = [...(el?.querySelectorAll('[data-ask-message]') ?? [])];
    const cell = cells.find((c) => c.getBoundingClientRect().bottom > middle) ?? cells.at(-1);
    keep.current = cell ? { cell, top: cell.getBoundingClientRect().top } : null;
    setShown({ from, to });
  }, []);

  useImperativeHandle(ref, () => ({
    getScrollableNode: node,
    moreBelow: () => more,
    scrollToEnd: () => {
      // Not scrollTo: react-native-web puts its own on the element, which takes `y` and would go to the top.
      if (!more) return node()?.scroll({ top: node()!.scrollHeight, behavior: 'smooth' });
      target.current = 'end';
      setShown({ from: Math.max(0, data.length - BATCH), to: null });
    },
    scrollToIndex: ({ index, viewOffset = 0 }) => {
      const id = data[index]?.id;
      if (!id) return;
      if (index >= start && index < end) return scrollToMessage(node(), id, viewOffset);
      // Far from what's shown: only the messages around it, not all of those between.
      target.current = { id, offset: viewOffset };
      setShown({ from: Math.max(0, index - 2), to: index + BATCH < data.length ? index + BATCH : null });
    },
  }));

  // Before the browser draws the change, so what's being read never moves.
  useLayoutEffect(() => {
    const el = node();
    const go = target.current;
    const kept = keep.current;
    if (el && go === 'end') el.scrollTop = el.scrollHeight;
    else if (go && go !== 'end') scrollToMessage(el, go.id, go.offset);
    else if (el && kept?.cell.isConnected) el.scrollTop += kept.cell.getBoundingClientRect().top - kept.top;
    keep.current = null;
    target.current = null;
  }, [shown]);

  const fill = useCallback(() => {
    const el = node();
    if (!el?.clientHeight) return;
    const above = el.scrollTop / el.clientHeight;
    const below = (el.scrollHeight - el.clientHeight - el.scrollTop) / el.clientHeight;
    if (start > 0 && above < AHEAD) show(Math.max(0, start - BATCH), more ? end : null);
    else if (more && below < AHEAD) show(start, end + BATCH < data.length ? end + BATCH : null);
    else if (!more && below < 0.02 && end - start > TRIM_COUNT && above > TRIM_SCREENS) show(end - BATCH, null);
  }, [data.length, end, more, show, start]);

  // Runs once watching starts, and as messages load, grow or the window does: the latest few may not
  // fill the screen.
  useLayoutEffect(() => {
    const el = node();
    if (!el) return;
    const observer = new ResizeObserver(fill);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [fill]);

  return (
    <ScrollView
      {...rest}
      ref={scroller}
      keyboardShouldPersistTaps="handled"
      // Every scroll event: react-native-web otherwise passes on only the first and last.
      scrollEventThrottle={1}
      onScroll={(e: NativeSyntheticEvent<NativeScrollEvent>) => {
        onScroll?.(e);
        fill();
      }}
    >
      {data.slice(start, end).map((m) => (
        <Cell key={m.id} message={m} renderItem={renderItem} />
      ))}
      {footer}
    </ScrollView>
  );
}

/** One message, saying which it is for the desktop selection menu's Select all (components/desktop/SelectionMenu). */
const Cell = memo(function Cell({ message, renderItem }: { message: Message; renderItem: Props['renderItem'] }) {
  return <View {...({ dataSet: { askMessage: message.id } } as object)}>{renderItem(message)}</View>;
});
