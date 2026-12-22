import Feather from '@expo/vector-icons/Feather';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type ScrollViewInstance, type ViewStyle } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { AccountChips } from '@/components/AccountChips';
import { BrandIcon } from '@/components/BrandIcon';
import type { Choice, ModelSection, Place } from '@/components/ModelPicker';
import { usageToneColor } from '@/components/SubscriptionUsageCard';
import type { Endpoint } from '@/lib/providers';
import { accountsOf, accountUsageKey, primaryDisplayAccount } from '@/lib/subscriptions/router';
import { formatResetTime, glanceWindows, shortWindowLabel } from '@/lib/subscriptions/usage';
import { popupRadius, useTheme } from '@/lib/theme';
import { useSettings } from '@/store/settings';
import { useSubscriptionUsage } from '@/store/subscriptionUsage';
import { DesktopPopup } from './DesktopDialog';

type HoverState = { pressed: boolean; hovered?: boolean };

type Props = {
  title: string;
  /** Where a new chat can run, listed down the side. Left out when there's no choice of it. */
  places?: Place[];
  sections: ModelSection[];
  query: string;
  /** Shows the search box. */
  onQuery?: (query: string) => void;
  /** Said when there are no models to list. */
  empty: string;
  /** Shown instead of the models, for a chat that can't change its own. */
  locked?: ReactNode;
  footer?: ReactNode;
  manage: { label: string; onPress: () => void };
  onClose: () => void;
};

const RAIL = 188;
const WIDTH = 520;
const HEIGHT = 680;

/**
 * Every model a chat can use, as a desktop shows it: a dialog with the places to run down its left
 * side and the models by provider on its right, under the ones starred as favorites. Rows drag into another order within their provider
 * (or move with Alt+Up and Alt+Down), and a provider moves with the arrows in its heading.
 */
export function ModelDialog({ title, places, sections, query, onQuery, empty, locked, footer, manage, onClose }: Props) {
  const { colors } = useTheme();
  const scroller = useRef<ScrollViewInstance>(null);
  const movable = sections.filter((s) => s.moveTo);
  const reorderable = sections.some((s) => s.data.length > 1 && s.data[0].moveTo);
  const choose = (item: Choice) => {
    item.onPress();
    onClose();
  };

  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose}>
      <Animated.View entering={FadeIn.duration(140)} style={StyleSheet.absoluteFill}>
        <DesktopPopup onClose={onClose} closeLabel="Close models" width={WIDTH + (places ? RAIL : 0)} height={HEIGHT}>
          <View style={[styles.header, { borderBottomColor: colors.border }]}>
            <Text role="heading" style={[styles.title, { color: colors.text }]}>
              {title}
            </Text>
            <IconButton icon="x" size={18} label="Close" onPress={onClose} />
          </View>

          <View style={styles.body}>
            {places && (
              <ScrollView
                style={[styles.rail, { backgroundColor: colors.sidebar, borderRightColor: colors.border }]}
                contentContainerStyle={styles.railContent}
                accessibilityRole="radiogroup"
              >
                <Text style={[styles.railLabel, { color: colors.textTertiary }]}>Run on</Text>
                {places.map((p) => (
                  <Pressable
                    key={p.id}
                    onPress={() => {
                      onQuery?.('');
                      p.pick();
                    }}
                    disabled={p.off && !p.on}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: p.on, disabled: p.off && !p.on }}
                    accessibilityLabel={`${p.name}${p.off ? ', can’t be reached' : ''}`}
                    {...({ title: p.off ? `${p.name} can’t be reached` : p.name } as object)}
                    style={({ pressed, hovered }: HoverState) => [
                      styles.place,
                      (p.on || hovered || pressed) && { backgroundColor: p.on ? colors.surfaceHover : colors.surface },
                      p.off && { opacity: 0.5 },
                    ]}
                  >
                    <View style={styles.icon}>
                      {p.brand ? <BrandIcon brand={p.brand} size={16} /> : <Feather name={p.icon} size={15} color={p.on ? colors.text : colors.textSecondary} />}
                    </View>
                    <Text numberOfLines={1} style={[styles.placeName, { color: p.on ? colors.text : colors.textSecondary }]}>
                      {p.name}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            )}

            <View style={styles.main}>
              {!locked && onQuery && (
                <View style={[styles.search, { backgroundColor: colors.surface }]}>
                  <Feather name="search" size={15} color={colors.textTertiary} />
                  <TextInput
                    autoFocus
                    value={query}
                    onChangeText={onQuery}
                    onSubmitEditing={() => {
                      const first = query.trim() ? sections[0]?.data[0] : undefined;
                      if (first) choose(first);
                    }}
                    placeholder="Search models"
                    accessibilityLabel="Search models"
                    placeholderTextColor={colors.textTertiary}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[styles.searchInput, { color: colors.text }]}
                  />
                  {!!query && <IconButton icon="x" label="Clear search" onPress={() => onQuery('')} />}
                </View>
              )}
              <ScrollView ref={scroller} style={styles.list} contentContainerStyle={locked ? undefined : styles.listContent} keyboardShouldPersistTaps="handled">
                {locked ??
                  (sections.length ? (
                    sections.map((section) => (
                      <View key={section.key} style={styles.group}>
                        <GroupHeading section={section} movable={movable} />
                        <Rows items={section.data} scroller={scroller} onChoose={choose} />
                      </View>
                    ))
                  ) : (
                    <Text style={[styles.empty, { color: colors.textSecondary }]}>{empty}</Text>
                  ))}
                {!locked && footer}
              </ScrollView>
            </View>
          </View>

          <View style={[styles.footer, { borderTopColor: colors.border }]}>
            <Pressable
              onPress={manage.onPress}
              accessibilityRole="button"
              style={({ pressed, hovered }: HoverState) => [styles.manage, (hovered || pressed) && { backgroundColor: colors.surface }]}
            >
              <Feather name="settings" size={15} color={colors.textSecondary} />
              <Text style={[styles.manageText, { color: colors.text }]}>{manage.label}</Text>
            </Pressable>
            {reorderable && !locked && <Text style={[styles.hint, { color: colors.textTertiary }]}>Drag models to reorder</Text>}
          </View>
        </DesktopPopup>
      </Animated.View>
    </Modal>
  );
}

function IconButton({ icon, label, size = 14, disabled, onPress }: { icon: keyof typeof Feather.glyphMap; label: string; size?: number; disabled?: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  const box = size + 14;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      {...({ title: label } as object)}
      style={({ hovered, pressed }: HoverState) => [
        styles.iconButton,
        { width: box, height: box },
        disabled ? { opacity: 0.3 } : (hovered || pressed) && { backgroundColor: colors.surfaceHover },
      ]}
    >
      <Feather name={icon} size={size} color={colors.textSecondary} />
    </Pressable>
  );
}

/** A provider's name, with its place among the providers and, for a subscription, what's left of it. */
function GroupHeading({ section, movable }: { section: ModelSection; movable: ModelSection[] }) {
  const { colors } = useTheme();
  const at = movable.indexOf(section);
  const sub = section.subscriptionEndpoint;
  return (
    <View style={styles.heading}>
      <View style={styles.headingRow}>
        {section.brand && (
          <View style={styles.icon}>
            <BrandIcon brand={section.brand} size={15} />
          </View>
        )}
        <Text numberOfLines={1} style={[styles.groupTitle, { color: colors.textSecondary }]}>
          {section.title}
        </Text>
        {sub && <Plan endpoint={sub} />}
        <View style={styles.headingActions}>
          {at >= 0 && movable.length > 1 && (
            <>
              <IconButton icon="chevron-up" label={`Move ${section.title} up`} disabled={at === 0} onPress={() => section.moveTo?.(movable[at - 1].key)} />
              <IconButton
                icon="chevron-down"
                label={`Move ${section.title} down`}
                disabled={at === movable.length - 1}
                onPress={() => section.moveTo?.(movable[at + 1].key)}
              />
            </>
          )}
          {sub && <RefreshUsage endpoint={sub} />}
        </View>
      </View>
      {sub && <AccountChips endpoint={sub} wrap />}
      {sub && <Usage endpoint={sub} />}
    </View>
  );
}

function useUsage(endpoint: Endpoint) {
  const byAccount = useSubscriptionUsage((s) => s.byAccount);
  const busy = useSubscriptionUsage((s) => s.loading);
  return {
    usage: primaryDisplayAccount(endpoint, byAccount)?.usage,
    loading: accountsOf(endpoint).some((a) => !!busy[accountUsageKey(endpoint.id, a.id)]),
  };
}

function Plan({ endpoint }: { endpoint: Endpoint }) {
  const { colors } = useTheme();
  const plan = useUsage(endpoint).usage?.plan ?? endpoint.subscriptionPlan;
  if (!plan) return null;
  return (
    <View style={[styles.plan, { backgroundColor: colors.surface }]}>
      <Text style={[styles.planText, { color: colors.textSecondary }]}>{plan}</Text>
    </View>
  );
}

function RefreshUsage({ endpoint }: { endpoint: Endpoint }) {
  const { colors } = useTheme();
  const { loading } = useUsage(endpoint);
  if (loading) {
    return (
      <View style={[styles.iconButton, styles.spinner]}>
        <ActivityIndicator size={14} color={colors.textTertiary} />
      </View>
    );
  }
  return <IconButton icon="refresh-cw" size={13} label={`Refresh ${endpoint.name} usage`} onPress={() => void useSubscriptionUsage.getState().refresh(endpoint, { force: true })} />;
}

/** What's left in each of the subscription's windows, side by side. */
function Usage({ endpoint }: { endpoint: Endpoint }) {
  const { colors } = useTheme();
  const { usage, loading } = useUsage(endpoint);
  const windows = glanceWindows(usage);
  if (!windows.length) {
    if (!loading && !usage?.error) return null;
    return <Text style={[styles.meterText, { color: colors.textTertiary }]}>{loading ? 'Checking usage…' : 'Usage unavailable right now'}</Text>;
  }
  return (
    <View style={styles.meters}>
      {windows.map((w) => {
        const tone = usageToneColor(w.remainingPercent, colors);
        const about = `${w.label}: ${w.remainingPercent}% left${w.resetsAt ? `, resets ${formatResetTime(w.resetsAt)}` : ''}`;
        return (
          <View key={w.id} accessible accessibilityLabel={about} {...({ title: about } as object)} style={styles.meter}>
            <Text numberOfLines={1} style={[styles.meterText, styles.meterLabel, { color: colors.textTertiary }]}>
              {shortWindowLabel(w.label)}
            </Text>
            <View style={[styles.track, { backgroundColor: colors.surfaceHover }]}>
              <View style={[styles.fill, { width: `${Math.max(2, w.remainingPercent)}%`, backgroundColor: tone }]} />
            </View>
            <Text style={[styles.meterText, styles.meterValue, { color: w.remainingPercent <= 25 ? tone : colors.textSecondary }]}>{w.remainingPercent}%</Text>
          </View>
        );
      })}
    </View>
  );
}

/** How close to the list's top or bottom a dragged row scrolls it, and how fast at most, in pixels. */
const EDGE = 44;
const SCROLL_STEP = 12;
const SHIFT = { transitionProperty: 'transform', transitionDuration: '140ms', transitionTimingFunction: 'cubic-bezier(0.23, 1, 0.32, 1)' } as unknown as ViewStyle;
/** The grip takes a finger's drag itself; elsewhere on a row a finger scrolls the list. */
const GRIP = { touchAction: 'none', cursor: 'grab' } as unknown as ViewStyle;

/**
 * A provider's models. The one being dragged follows the pointer up and down its own list while the
 * rows it passes step aside. The order changes once, when it's dropped.
 */
function Rows({ items, scroller, onChoose }: { items: Choice[]; scroller: RefObject<ScrollViewInstance | null>; onChoose: (item: Choice) => void }) {
  const { colors } = useTheme();
  const [drag, setDrag] = useState<{ from: number; to: number; size: number } | null>(null);
  const rows = useRef<unknown[]>([]);
  const justDragged = useRef(false);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const start = (event: unknown, from: number) => {
    const down = (event as { nativeEvent: PointerEvent }).nativeEvent;
    if (down.button !== 0 || items.length < 2 || !items[from].moveTo) return;
    if (down.pointerType === 'touch' && !(down.target as Element).closest('[data-grip]')) return;
    const row = rows.current[from] as HTMLElement | null;
    const list = scroller.current?.getScrollableNode() as unknown as HTMLElement | undefined;
    if (!row || !list) return;
    stop.current?.();
    const size = row.offsetHeight;
    const startY = down.clientY;
    const startScroll = list.scrollTop;
    const body = document.body.style;
    const before = { cursor: body.cursor, userSelect: body.userSelect };
    let y = startY;
    let to = from;
    let frame = 0;

    // Runs every frame of the drag, as the list can scroll under a pointer held still at its edge.
    const step = () => {
      frame = requestAnimationFrame(step);
      const box = list.getBoundingClientRect();
      const past = y < box.top + EDGE ? y - box.top - EDGE : y > box.bottom - EDGE ? y - box.bottom + EDGE : 0;
      const wanted = y - startY + list.scrollTop - startScroll;
      const inside = Math.min((items.length - 1 - from) * size, Math.max(-from * size, wanted));
      // Past the end of its own provider there's nowhere further to go, so the list stays put.
      if (past && inside === wanted) list.scrollTop += Math.max(-1, Math.min(1, past / EDGE)) * SCROLL_STEP;
      row.style.transform = `translateY(${inside}px)`;
      const next = from + Math.round(inside / size);
      if (next === to) return;
      to = next;
      setDrag({ from, to, size });
    };
    const move = (e: PointerEvent) => {
      y = e.clientY;
      if (frame || Math.abs(y - startY) < 5) return;
      body.cursor = 'grabbing';
      body.userSelect = 'none';
      setDrag({ from, to, size });
      step();
    };
    const finish = (drop: boolean) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key, true);
      stop.current = null;
      if (!frame) return;
      cancelAnimationFrame(frame);
      row.style.transform = '';
      body.cursor = before.cursor;
      body.userSelect = before.userSelect;
      // The click that ends the drag isn't a choice.
      justDragged.current = true;
      setTimeout(() => (justDragged.current = false), 0);
      setDrag(null);
      if (drop && to !== from) items[from].moveTo?.(items[to]);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    // Escape puts the row back rather than closing the dialog.
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !frame) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      // The Modal closes as the key comes back up.
      window.addEventListener('keyup', (released) => released.stopPropagation(), { capture: true, once: true });
      cancel();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key, true);
    stop.current = cancel;
  };

  const nudge = (event: unknown, index: number) => {
    const e = event as KeyboardEvent;
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const target = items[index + (e.key === 'ArrowUp' ? -1 : 1)];
    if (target && !drag) items[index].moveTo?.(target);
  };

  // Dragging counts in rows of one height, so a pair among the favorites makes them all as tall.
  const tall = items.some((item) => item.detail);

  return items.map((item, index) => {
    const lifted = drag?.from === index;
    const shift = !drag || lifted ? 0 : index > drag.from && index <= drag.to ? -drag.size : index < drag.from && index >= drag.to ? drag.size : 0;
    const grip = items.length > 1 && item.moveTo;
    return (
      <View
        key={item.key}
        ref={(node) => {
          rows.current[index] = node;
        }}
        {...(grip ? ({ onPointerDown: (e: unknown) => start(e, index), onKeyDown: (e: unknown) => nudge(e, index) } as object) : undefined)}
        style={[lifted && styles.lifted, drag && !lifted && [SHIFT, { transform: [{ translateY: shift }] }]]}
      >
        <Pressable
          onPress={() => {
            if (!justDragged.current) onChoose(item);
          }}
          accessibilityRole="button"
          accessibilityState={{ selected: item.selected }}
          style={({ pressed, hovered }: HoverState) => [
            styles.row,
            tall && styles.tallRow,
            item.selected && { backgroundColor: colors.sidebar },
            (lifted || (!drag && (hovered || pressed))) && { backgroundColor: colors.surface },
          ]}
        >
          {({ hovered }: HoverState) => (
            <>
              {(item.detail || item.brand) && (
                <View style={styles.icon}>
                  {item.detail ? <Feather name="repeat" size={15} color={colors.link} /> : <BrandIcon brand={item.brand!} size={17} />}
                </View>
              )}
              <View style={styles.names}>
                <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>
                  {item.display}
                </Text>
                {!!item.detail && (
                  <Text numberOfLines={1} style={[styles.detail, { color: colors.textSecondary }]}>
                    {item.detail}
                  </Text>
                )}
              </View>
              {!!item.from && (
                <Text numberOfLines={1} style={[styles.from, { color: colors.textTertiary }]}>
                  {item.from}
                </Text>
              )}
              {item.selected && <Feather name="check" size={16} color={colors.text} />}
              {item.favoriteKey && <View style={styles.starRoom} />}
              {grip && (
                <View
                  {...({ dataSet: { grip: '' }, title: 'Drag to reorder, or press Alt+Up or Alt+Down' } as object)}
                  style={[styles.grip, GRIP, { opacity: lifted || (hovered && !drag) ? 1 : 0.35 }]}
                >
                  <MaterialCommunityIcons name="drag-vertical" size={18} color={colors.textTertiary} />
                </View>
              )}
            </>
          )}
        </Pressable>
        {/* Over the row rather than in it, as a button can't hold another. */}
        {item.favoriteKey && (
          <Star
            item={item}
            right={grip ? 34 : 6}
            onPress={() => {
              if (!justDragged.current) useSettings.getState().setFavoriteModel(item.favoriteKey!, !item.favorite);
            }}
          />
        )}
      </View>
    );
  });
}

/** Keeps a model in the Favorites on top of the list, or takes it out. */
function Star({ item, right, onPress }: { item: Choice; right: number; onPress: () => void }) {
  const { colors } = useTheme();
  const label = item.favorite ? 'Remove from Favorites' : 'Add to Favorites';
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${item.display}`}
      {...({ title: label } as object)}
      style={({ hovered, pressed }: HoverState) => [
        styles.iconButton,
        styles.star,
        { right, opacity: item.favorite || hovered ? 1 : 0.5 },
        (hovered || pressed) && { backgroundColor: colors.surfaceHover },
      ]}
    >
      <MaterialCommunityIcons name={item.favorite ? 'star' : 'star-outline'} size={17} color={item.favorite ? colors.text : colors.textTertiary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', height: 52, paddingLeft: 20, paddingRight: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { flex: 1, fontSize: 16, fontWeight: '600' },
  iconButton: { borderRadius: popupRadius.row, alignItems: 'center', justifyContent: 'center' },
  spinner: { width: 27, height: 27 },
  body: { flex: 1, flexDirection: 'row', minHeight: 0 },
  rail: { width: RAIL, flexGrow: 0, flexShrink: 0, borderRightWidth: StyleSheet.hairlineWidth },
  railContent: { padding: 8, gap: 2 },
  railLabel: { fontSize: 12, fontWeight: '600', paddingHorizontal: 10, paddingTop: 8, paddingBottom: 6 },
  place: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 34, paddingHorizontal: 8, borderRadius: popupRadius.row },
  placeName: { flex: 1, fontSize: 13.5, fontWeight: '500' },
  main: { flex: 1, minWidth: 0 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 36, marginHorizontal: 12, marginTop: 12, marginBottom: 4, paddingLeft: 11, paddingRight: 4, borderRadius: 9 },
  // The box around it shows where it is, so the browser's own focus ring would only double it.
  searchInput: { flex: 1, minWidth: 0, height: '100%', fontSize: 14, outlineWidth: 0 },
  list: { flex: 1 },
  listContent: { paddingHorizontal: 12, paddingTop: 4, paddingBottom: 12 },
  group: { paddingTop: 10 },
  heading: { paddingLeft: 10, paddingRight: 6, paddingBottom: 6, gap: 6 },
  headingRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 28 },
  headingActions: { flexDirection: 'row', alignItems: 'center', marginLeft: 'auto' },
  groupTitle: { fontSize: 13, fontWeight: '600', flexShrink: 1 },
  plan: { borderRadius: 5, paddingHorizontal: 6, paddingVertical: 1 },
  planText: { fontSize: 11, fontWeight: '600' },
  meters: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 20, rowGap: 4, paddingRight: 4 },
  meter: { flexDirection: 'row', alignItems: 'center', gap: 8, flexGrow: 1, flexBasis: 150 },
  meterText: { fontSize: 12, fontWeight: '500' },
  meterLabel: { maxWidth: 70 },
  meterValue: { minWidth: 32, textAlign: 'right', fontVariant: ['tabular-nums'] },
  track: { flex: 1, height: 4, borderRadius: 2, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 2 },
  icon: { width: 20, alignItems: 'center', justifyContent: 'center' },
  lifted: { zIndex: 1, borderRadius: popupRadius.row, shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 12, shadowOffset: { width: 0, height: 4 } },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 38, paddingLeft: 10, paddingRight: 6, borderRadius: popupRadius.row },
  tallRow: { minHeight: 50 },
  names: { flex: 1, minWidth: 0 },
  name: { fontSize: 14 },
  detail: { fontSize: 12, marginTop: 1 },
  from: { fontSize: 12, flexShrink: 0, maxWidth: 140 },
  star: { position: 'absolute', top: '50%', marginTop: -14, width: 28, height: 28 },
  starRoom: { width: 24 },
  grip: { width: 24, height: 28, alignItems: 'center', justifyContent: 'center' },
  empty: { textAlign: 'center', padding: 32, fontSize: 14, lineHeight: 20 },
  // The card keeps 10 clear under this, which the padding above the button matches.
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 10, paddingHorizontal: 10, borderTopWidth: StyleSheet.hairlineWidth },
  manage: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 32, paddingHorizontal: 10, borderRadius: popupRadius.row },
  manageText: { fontSize: 13.5, fontWeight: '500' },
  hint: { fontSize: 12, paddingRight: 10 },
});
