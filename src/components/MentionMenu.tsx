import Feather from '@expo/vector-icons/Feather';
import { useEffect, useLayoutEffect, type RefObject, useMemo, useRef, useState, type ComponentRef } from 'react';
import { BackHandler, Platform, Pressable, SectionList, StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, interpolate, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { FileIcon } from '@/components/FileIcon';
import { OverlayPortal } from '@/components/OverlayHost';
import { PluginTile } from '@/components/PluginIcon';
import { itemUri } from '@/lib/library';
import { SLASH_KINDS, type MentionOption, type MentionSection } from '@/lib/mentions';
import { useWideLayout } from '@/lib/layout';
import { popupRadius, useTheme, type Colors } from '@/lib/theme';

// Same motion as the composer's other popovers: a quick ease-out in, a shorter exit.
const ENTER = { duration: 200, easing: Easing.bezier(0.23, 1, 0.32, 1) };
const EXIT = { duration: 120, easing: Easing.bezier(0.3, 0, 0.8, 0.6) };
const ICON = 32;
const CARD_PAD = 6;
// The desktop app, with a mouse and keyboard to move through the list.
const WEB = Platform.OS === 'web';
// Scrolling the list under a still pointer makes the browser report a hover; for this long after a
// key moves the mark, a hover is taken for the list moving rather than the mouse, and ignored.
const KEY_HOVER_GRACE = 250;

type Props = {
  input: RefObject<unknown>;
  visible: boolean;
  sections: MentionSection[];
  /** What has been typed after the "@" or "/", bolded where a name starts with it. */
  query: string;
  /** The composer box's left edge and width in the overlay host; the card spans the box. */
  left: number;
  width: number;
  /** Screen distance from the top of the composer down to the bottom of the screen. */
  bottom: number;
  maxHeight: number;
  /** Opened from the plus menu rather than by typing: a tap outside closes it. */
  modal?: boolean;
  onPick: (option: MentionOption) => void;
  /** Goes into a folder, chat or the Library (an option with `enter`), to pick from what's in it. */
  onEnter?: (option: MentionOption) => void;
  onClose: () => void;
};

/**
 * The list of what an "@" or "/" can point at, floating above the composer while it's typed. It
 * lives in the root in-window overlay host like the composer's other popovers, so the keyboard
 * stays up. Typed, it takes no touches outside itself, so the text can still be tapped into.
 */
export function MentionMenu({ input, visible, sections, query, left, width, bottom, maxHeight, modal = false, onPick, onEnter, onClose }: Props) {
  const { colors } = useTheme();
  const wide = useWideLayout();
  const reduceMotion = useReducedMotion();
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);
  // The list empties as the menu closes; the card keeps showing the last one through the exit.
  const [last, setLast] = useState({ sections, query, modal });
  if (visible && (last.sections !== sections || last.query !== query || last.modal !== modal)) {
    setLast({ sections, query, modal });
  }
  const shown = visible ? { sections, query, modal } : last;

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [visible, onClose]);

  // With a mouse and keyboard one row is always marked: the top one to begin with, then the one
  // under the pointer or moved to with the arrow keys. Enter picks it; Tab goes into it when it's a
  // folder, a chat or the Library, and otherwise picks it too.
  const options = useMemo(() => shown.sections.flatMap((s) => s.data), [shown.sections]);
  const order = useMemo(() => new Map(options.map((o, i) => [o.key, i])), [options]);
  const [mark, setMark] = useState({ options, index: 0, byKey: false });
  if (mark.options !== options) setMark({ options, index: 0, byKey: false });
  const marked = mark.options === options ? Math.min(mark.index, options.length - 1) : 0;
  // Set for a moment after a key moves the mark.
  const keyHold = useRef<ReturnType<typeof setTimeout> | null>(null);

  const list = useRef<SectionList<MentionOption, MentionSection>>(null);
  useLayoutEffect(() => {
    if (!visible || !options.length) return;
    // Results shrink underneath the pointer while filtering. Start at the first
    // match, not the previous scroll offset or whatever moved under the mouse.
    if (WEB) {
      const node = list.current?.getScrollableNode() as unknown as HTMLElement | undefined;
      if (node) node.scrollTop = 0;
    } else list.current?.scrollToLocation({ sectionIndex: 0, itemIndex: 0, animated: false });
  }, [options, visible]);

  useLayoutEffect(() => {
    if (!WEB || !visible || options.length === 0) return;
    // Caught on the way down, before the composer's own Enter (send) and the browser's Tab (next field).
    const onKey = (e: KeyboardEvent) => {
      if (!modal && e.target !== input.current) return;
      if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (step) {
        if (keyHold.current) clearTimeout(keyHold.current);
        keyHold.current = setTimeout(() => (keyHold.current = null), KEY_HOVER_GRACE);
        setMark({ options, index: (marked + step + options.length) % options.length, byKey: true });
      } else if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
        const option = options[marked];
        if (option && e.key === 'Tab' && option.enter && onEnter) onEnter(option);
        else if (option) onPick(option);
      } else if (e.key === 'Escape') {
        onClose();
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [visible, options, marked, onPick, onEnter, onClose, modal, input]);

  const hover = (index: number) => {
    if (keyHold.current) return;
    if (index !== marked) setMark({ options, index, byKey: false });
  };

  const open = useSharedValue(0);
  useEffect(() => {
    if (visible) {
      open.set(withTiming(1, ENTER));
      return;
    }
    if (mounted) {
      open.set(
        withTiming(0, EXIT, (finished) => {
          'worklet';
          if (finished) scheduleOnRN(setMounted, false);
        })
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const cardStyle = useAnimatedStyle(() => ({
    opacity: open.value,
    transform: [
      { translateY: interpolate(open.value, [0, 1], [reduceMotion ? 0 : 8, 0]) },
      { scale: interpolate(open.value, [0, 1], reduceMotion ? [1, 1] : [0.97, 1]) },
    ],
  }));

  if (!mounted) return null;

  return (
    <OverlayPortal>
      {shown.modal && (
        <Pressable
          style={StyleSheet.absoluteFill}
          pointerEvents={visible ? 'auto' : 'none'}
          onPress={visible ? onClose : undefined}
          accessibilityLabel="Close"
        />
      )}
      <Animated.View
        pointerEvents={visible ? 'box-none' : 'none'}
        style={[styles.anchor, { left, width, bottom }, cardStyle]}
      >
        {/* The card's padding, not the list's, keeps the rows off its rounded ends, so the list's
            scrollbar stops short of the corners too. */}
        <View
          style={[
            styles.card,
            wide && styles.cardWide,
            { backgroundColor: wide ? colors.popover : colors.surface, borderColor: wide ? colors.popoverBorder : colors.border },
          ]}
        >
          <SectionList<MentionOption, MentionSection>
            ref={list}
            sections={shown.sections}
            keyExtractor={(o) => o.key}
            // Rows redraw as the mark moves.
            extraData={marked}
            // Taps pick at once, with the keyboard left up.
            keyboardShouldPersistTaps="always"
            stickySectionHeadersEnabled={false}
            initialNumToRender={12}
            windowSize={5}
            maxToRenderPerBatch={8}
            style={{ maxHeight: Math.max(120, maxHeight - CARD_PAD * 2) }}
            contentContainerStyle={styles.content}
            renderSectionHeader={({ section }) => (
              <Text style={[styles.section, { color: colors.textTertiary }]}>{section.title}</Text>
            )}
            renderItem={({ item }) => {
              const index = order.get(item.key) ?? -1;
              const active = WEB && index === marked;
              return (
                <Row
                  option={item}
                  query={shown.query}
                  colors={colors}
                  active={active}
                  reveal={active && mark.byKey}
                  onHover={WEB ? () => hover(index) : undefined}
                  onPress={() => onPick(item)}
                  onEnter={item.enter && onEnter ? () => onEnter(item) : undefined}
                />
              );
            }}
          />
        </View>
      </Animated.View>
    </OverlayPortal>
  );
}

type RowProps = {
  option: MentionOption;
  query: string;
  colors: Colors;
  /** The marked row: the one Tab or Enter would pick. */
  active: boolean;
  /** Marked with an arrow key, so it's scrolled into view. */
  reveal: boolean;
  onHover?: () => void;
  onPress: () => void;
  /** For a folder, chat or the Library: goes into it. */
  onEnter?: () => void;
};

function Row({ option, query, colors, active, reveal, onHover, onPress, onEnter }: RowProps) {
  const slash = SLASH_KINDS.includes(option.kind);
  // The part of the name that was typed shows bold, the way it was matched.
  const name = slash ? option.title.slice(1) : option.title;
  const typed = query && name.toLowerCase().startsWith(query.toLowerCase()) ? query.length : 0;
  const ref = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    // On the web the row is a DOM element; just enough scrolling to show it whole.
    if (reveal) (ref.current as unknown as HTMLElement | null)?.scrollIntoView?.({ block: 'nearest' });
  }, [reveal]);
  // The row's highlight covers its open button too, so it's kept here rather than by the pick button.
  const [pressed, setPressed] = useState(false);
  // Side by side, not one in the other: a button can't hold another on the web.
  return (
    <View ref={ref} style={[styles.row, WEB && styles.rowWeb, (pressed || active) && { backgroundColor: colors.surfaceHover }]}>
      <Pressable
        onPress={onPress}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        onPointerMove={onHover}
        style={styles.pick}
        accessibilityRole="button"
        accessibilityLabel={`${option.title}${option.subtitle ? `, ${option.subtitle}` : ''}`}
      >
        <OptionIcon option={option} colors={colors} />
        <View style={styles.texts}>
          <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
            {slash && '/'}
            {typed > 0 && <Text style={styles.typed}>{name.slice(0, typed)}</Text>}
            {name.slice(typed)}
          </Text>
          {!!option.subtitle && (
            <Text numberOfLines={1} style={[styles.subtitle, { color: colors.textSecondary }]}>
              {option.subtitle}
            </Text>
          )}
        </View>
      </Pressable>
      {onEnter && (
        <Pressable
          onPress={onEnter}
          onPointerMove={onHover}
          hitSlop={6}
          style={({ pressed: down, hovered }: { pressed: boolean; hovered?: boolean }) => [
            styles.enter,
            (down || hovered) && { backgroundColor: colors.border },
          ]}
          accessibilityRole="button"
          accessibilityLabel={`Open ${option.title}`}
          {...(WEB ? { title: 'Show what’s in it (Tab)' } : {})}
        >
          {WEB && active && <Text style={[styles.enterKey, { color: colors.textTertiary }]}>Tab</Text>}
          <Feather name="chevron-right" size={18} color={colors.textSecondary} />
        </Pressable>
      )}
    </View>
  );
}

function OptionIcon({ option, colors }: { option: MentionOption; colors: Colors }) {
  if (option.kind === 'plugin' && option.plugin) return <PluginTile id={option.plugin} size={ICON} />;
  // A Library file shows its picture.
  if (option.item) return <FileIcon name={option.item.name} uri={itemUri(option.item)} size={ICON} />;
  if (option.kind === 'file') return <FileIcon name={option.label} size={ICON} />;
  const icon = option.icon ?? (option.kind === 'folder' ? 'folder' : 'hash');
  return (
    <View style={[styles.tile, { backgroundColor: colors.surfaceHover }]}>
      <Feather name={icon} size={16} color={colors.text} />
    </View>
  );
}

const styles = StyleSheet.create({
  anchor: { position: 'absolute', transformOrigin: '50% 100%' },
  card: {
    borderRadius: 22,
    paddingVertical: CARD_PAD,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 10 },
    elevation: 14,
  },
  cardWide: { borderRadius: popupRadius.menu + 2, borderWidth: 1 },
  content: {},
  section: { fontSize: 12, fontWeight: '600', letterSpacing: 0.3, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', paddingRight: 12, marginHorizontal: 4, borderRadius: 14 },
  // The padding is the pick button's, so all of the row but its open button picks.
  pick: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 12, paddingVertical: 7 },
  // Nested in the desktop card's tighter curve.
  rowWeb: { borderRadius: 10 },
  tile: { width: ICON, height: ICON, borderRadius: ICON / 4, alignItems: 'center', justifyContent: 'center' },
  texts: { flex: 1, minWidth: 0 },
  title: { fontSize: 15 },
  typed: { fontWeight: '700' },
  subtitle: { fontSize: 13, marginTop: 1 },
  enter: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 8, marginLeft: 6, marginRight: -6 },
  enterKey: { fontSize: 11, fontWeight: '600' },
});
