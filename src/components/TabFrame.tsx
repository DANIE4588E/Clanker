import { memo, useCallback, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View, type ViewStyle } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  LinearTransition,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import Feather from '@expo/vector-icons/Feather';
import { router, useIsFocused } from 'expo-router';
import * as Haptics from '@/lib/haptics';
import { useWideLayout } from '@/lib/layout';
import {
  arrangementOf,
  BAR_HEIGHT,
  BAR_PADDING,
  barFull,
  centreOf,
  drawn,
  GRID,
  isFeature,
  move,
  placeAt,
  sameArrangement,
  spotAt,
  tileWidth,
  type Arrangement,
  type FeatureId,
  type Geometry,
  type Spot,
  type TabId,
} from '@/lib/navLayout';
import { hasTabBar, pageOfTab, SECTIONS, TAB_ROUTES, tabOfRoute, useAgentOnMain, useOpenTab } from '@/lib/sections';
import { useTheme } from '@/lib/theme';
import { useNav } from '@/store/nav';
import { useUI } from '@/store/ui';
import { onRightClick, sayBarFull, usePinMenu } from './PinMenu';
import { BarContext, FrameContext, SettledFocusContext, TabRootContext, useSettledFocus, useTabFrame, type Frame } from './tabFrameContext';
import { addPage, arrive, goingTo, highlight, setOff, side, startOf, stay } from './tabMotion';
import { MenuBars, SectionBadge, SectionIcon, SectionTileIcon } from './SectionIcon';

/** How long to hold before one lifts, and how far it then has to go to count as dragged. */
const HOLD_MS = 320;
const DRAG_SLOP = 10;
const SETTLE = LinearTransition.duration(180);
/** How long a dropped one takes to slide into its place. */
const DROP_MS = 130;
const POP = { damping: 16, stiffness: 320 };
/** How far to the side a tab's page starts as it comes in. */
const ENTER_SHIFT = 20;
/** The widest the highlight behind a tab gets. */
const TAB_MAX = 84;
/** How strong the icon of a tab that isn't open is. */
const DIM = 0.66;

/** The round button at a page's own header: the sidebar's on a tab, and back on any other page. */
export function PageLeadButton() {
  const { colors } = useTheme();
  const tab = useContext(TabRootContext);
  return (
    <Pressable
      onPress={() => (tab ? useUI.getState().setDrawerOpen(true) : router.back())}
      accessibilityRole="button"
      accessibilityLabel={tab ? 'Open sidebar' : 'Back'}
      style={[styles.lead, { backgroundColor: colors.chrome }]}
    >
      {tab ? <MenuBars color={colors.text} /> : <Feather name="arrow-left" size={22} color={colors.text} />}
    </Pressable>
  );
}

/**
 * Goes around each screen, with a phone's tab bar under it: the tabs, and every page opened from them
 * (a project, its chats, Settings). Each has a bar of its own rather than sharing one.
 */
export function TabFrame({ name, root, children }: { name: string; root: boolean; children: ReactNode }) {
  const focused = useDeferredValue(useIsFocused());
  return (
    <SettledFocusContext.Provider value={focused}>
      {hasTabBar(name) ? (
        <Framed name={name} root={root}>
          {children}
        </Framed>
      ) : (
        children
      )}
    </SettledFocusContext.Provider>
  );
}

function Framed({ name, root, children }: { name: string; root: boolean; children: ReactNode }) {
  const wide = useWideLayout();
  const { width } = useWindowDimensions();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const tabs = useNav((s) => s.tabs);
  const order = useNav((s) => s.order);
  const saved = useMemo(() => arrangementOf(tabs, order), [tabs, order]);
  const bar = !wide;
  // The tab this screen is, when it was opened as one; any other page is inside the tab `current`.
  const own = TAB_ROUTES[name];
  const id = root && own && tabs.includes(own) ? own : undefined;
  const current = tabOfRoute(name, tabs);
  // Tiles can be dragged too, so there the whole page listens; elsewhere only the bar does.
  const whole = own === 'more';
  const barHeight = BAR_HEIGHT + insets.bottom;

  const [drag, setDrag] = useState<{ spot: Spot; at: Arrangement; zone: 'tabs' | 'more' } | null>(null);
  const live = useRef<{ spot: Spot; at: Arrangement; x: number; y: number; moved: boolean; zone: 'tabs' | 'more'; full: boolean } | null>(null);
  const box = useRef({ width: 0, height: 0 });
  const grid = useRef({ top: 0, from: 0, to: 0 });
  const endedAt = useRef(0);
  const { show: showMenu, menu } = usePinMenu();

  // The lifted one's centre, and its pull back to where it was picked up until it's dragged off.
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const backX = useSharedValue(0);
  const backY = useSharedValue(0);
  const lift = useSharedValue(1);
  // Where it would go if it were let go now, and whether it's been dragged at all. The UI thread has
  // them so a drop starts to settle at once, whatever the app is busy with.
  const dropX = useSharedValue(0);
  const dropY = useSharedValue(0);
  const dragged = useSharedValue(false);
  const landing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(landing.current), []);
  // How far the page has come in after a tap on its tab. Once it's in place it has no transform, which
  // on the web would hold what's fixed to the window.
  const [start0] = useState(() => (id ? startOf(id) : 1));
  const enter = useSharedValue(start0);
  useLayoutEffect(() => (id ? addPage(id, enter) : undefined), [id, enter]);
  const pageStyle = useAnimatedStyle(() => {
    const p = enter.get();
    return { opacity: p, transform: p < 1 ? [{ translateX: (1 - p) * ENTER_SHIFT * side.get() }] : [] };
  });
  // The bar's top in the frame, for the UI thread.
  const barTop = useSharedValue(0);

  const geometry = (): Geometry => ({ ...box.current, bar: barHeight, ...(whole ? { grid: grid.current.top } : null) });
  /** A touch on the bar alone is measured from the bar's top. */
  const inFrame = (ty: number) => (whole ? ty : ty + box.current.height - barHeight);

  const start = (tx: number, ty: number) => {
    const { tabs, order } = useNav.getState();
    const at = arrangementOf(tabs, order);
    const fy = inFrame(ty);
    const spot = spotAt(tx, fy, geometry(), at);
    // Between tiles, or on one that's scrolled out from under the header or the search box.
    if (!spot || (spot.zone === 'more' && (fy < grid.current.from || fy > grid.current.to))) return;
    clearTimeout(landing.current);
    dragged.set(false);
    live.current = { spot, at, x: tx, y: fy, moved: false, zone: spot.zone, full: false };
    x.set(tx);
    y.set(fy);
    backX.set(spot.x + spot.width / 2 - tx);
    backY.set(spot.y + spot.height / 2 - fy);
    lift.set(1);
    lift.set(withSpring(1.08, POP));
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setDrag({ spot, at, zone: spot.zone });
  };

  const aim = (id: TabId, at: Arrangement) => {
    const to = centreOf(id, geometry(), at);
    dropX.set(to.x);
    dropY.set(to.y);
    return to;
  };

  const follow = (tx: number, ty: number) => {
    const l = live.current;
    if (!l) return;
    const fy = inFrame(ty);
    if (!l.moved) {
      if (Math.hypot(tx - l.x, fy - l.y) < DRAG_SLOP) return;
      l.moved = true;
      aim(l.spot.id, l.at);
      dragged.set(true);
      backX.set(withTiming(0, { duration: 120 }));
      backY.set(withTiming(0, { duration: 120 }));
    }
    const place = placeAt(tx, fy, geometry(), l.at, l.spot.id);
    l.full = place.zone === 'tabs' && barFull(l.at.tabs, l.spot.id);
    const next = move(l.at, l.spot.id, place);
    const zone = next.tabs.includes(l.spot.id) ? 'tabs' : 'more';
    if (sameArrangement(next, l.at) && zone === l.zone) return;
    l.at = next;
    l.zone = zone;
    aim(l.spot.id, next);
    void Haptics.selectionAsync();
    setDrag({ spot: l.spot, at: next, zone });
  };

  const finish = (done: boolean, wx: number, wy: number) => {
    const l = live.current;
    if (!l) return;
    live.current = null;
    endedAt.current = Date.now();
    if (done && l.moved) {
      // It's on its way already; this is for a last move the UI thread hadn't been told of.
      const to = aim(l.spot.id, l.at);
      x.set(withTiming(to.x, { duration: DROP_MS }));
      y.set(withTiming(to.y, { duration: DROP_MS }));
      landing.current = setTimeout(() => setDrag(null), DROP_MS);
      useNav.getState().arrange(l.at);
      if (l.full) sayBarFull();
      return;
    }
    setDrag(null);
    if (!done) return;
    if (isFeature(l.spot.id)) {
      const id = l.spot.id;
      const show = () => showMenu(id, { x: wx, y: wy });
      // A browser follows a finger's lift with a click, which would land beside the menu and shut it.
      if (Platform.OS === 'web') setTimeout(show, 80);
      else show();
    }
  };

  const pan = usePanGesture({
    enabled: bar,
    activateAfterLongPress: HOLD_MS,
    maxPointers: 1,
    shouldCancelWhenOutside: false,
    onActivate: (e) => {
      'worklet';
      scheduleOnRN(start, e.x, e.y);
    },
    onUpdate: (e) => {
      'worklet';
      x.set(e.x);
      y.set(whole ? e.y : e.y + barTop.get());
      scheduleOnRN(follow, e.x, e.y);
    },
    onFinalize: (e) => {
      'worklet';
      if (!e.canceled && dragged.get()) {
        x.set(withTiming(dropX.get(), { duration: DROP_MS }));
        y.set(withTiming(dropY.get(), { duration: DROP_MS }));
        lift.set(withTiming(1, { duration: DROP_MS }));
      }
      scheduleOnRN(finish, !e.canceled, e.absoluteX, e.absoluteY);
    },
  });

  // In a browser, a finger moving over the page scrolls it, which ends the drag: not while one is held.
  useEffect(() => {
    if (Platform.OS !== 'web' || !bar) return;
    const still = (e: TouchEvent) => {
      if (live.current && e.cancelable) e.preventDefault();
    };
    document.addEventListener('touchmove', still, { passive: false });
    return () => document.removeEventListener('touchmove', still);
  }, [bar]);

  const held = useCallback(() => !!live.current || Date.now() - endedAt.current < 120, []);
  const setGrid = useCallback((next: { top: number; from: number; to: number }) => {
    grid.current = next;
  }, []);
  const at = drag?.at ?? saved;
  const dragging = drag?.spot.id ?? null;
  const frame = useMemo<Frame>(() => ({ at, saved, dragging, setGrid, showMenu, held }), [at, saved, dragging, setGrid, showMenu, held]);

  const tabBar = bar && <TabBar current={current} page={id} at={at} dragging={dragging} height={barHeight} target={!!drag && drag.spot.zone === 'more'} />;
  const page = (
    <View
      style={styles.frame}
      collapsable={false}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        box.current = { width, height };
        barTop.set(height - barHeight);
      }}
    >
      <Animated.View style={[styles.page, pageStyle]}>{children}</Animated.View>
      {whole || !tabBar ? (
        tabBar
      ) : (
        <GestureDetector gesture={pan}>
          <View collapsable={false}>{tabBar}</View>
        </GestureDetector>
      )}
      {drag && (
        <Lifted
          id={drag.spot.id}
          zone={drag.zone}
          width={tileWidth(width)}
          x={x}
          y={y}
          backX={backX}
          backY={backY}
          lift={lift}
          background={colors.surfaceHover}
        />
      )}
      {menu}
    </View>
  );
  return (
    <BarContext.Provider value={bar}>
      <TabRootContext.Provider value={bar && !!id}>
        <FrameContext.Provider value={frame}>{whole ? <GestureDetector gesture={pan}>{page}</GestureDetector> : page}</FrameContext.Provider>
      </TabRootContext.Provider>
    </BarContext.Provider>
  );
}

type Shared = ReturnType<typeof useSharedValue<number>>;

/** The one being held, drawn over the page under the finger: a tile over the More page, an icon over the bar. */
function Lifted({ id, zone, width, x, y, backX, backY, lift, background }: {
  id: TabId;
  zone: 'tabs' | 'more';
  width: number;
  x: Shared;
  y: Shared;
  backX: Shared;
  backY: Shared;
  lift: Shared;
  background: string;
}) {
  const { colors } = useTheme();
  const still = useReducedMotion();
  const wiggle = useSharedValue(0);
  useEffect(() => {
    if (still) return;
    wiggle.set(withRepeat(withSequence(withTiming(1, { duration: 110 }), withTiming(-1, { duration: 110 })), -1, true));
    return () => cancelAnimation(wiggle);
  }, [still, wiggle]);
  const tile = zone === 'more' && isFeature(id);
  const w = tile ? width : 60;
  const h = tile ? GRID.tile : 60;
  const style = useAnimatedStyle(() => ({
    transform: [
      { translateX: x.get() + backX.get() - w / 2 },
      { translateY: y.get() + backY.get() - h / 2 },
      { scale: lift.get() },
      { rotate: `${wiggle.get() * 1.6}deg` },
    ],
  }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.lifted, { width: w, height: h, borderRadius: tile ? 26 : 30, backgroundColor: background, borderColor: colors.accent }, style]}
    >
      {tile ? <TileFace id={id} /> : <SectionIcon id={id} size={25} color={colors.text} />}
    </Animated.View>
  );
}

/** What a tile on the More page shows. */
export function TileFace({ id }: { id: FeatureId }) {
  const { colors } = useTheme();
  return (
    <View style={styles.tileFace}>
      <View style={styles.tileTop}>
        <Text numberOfLines={1} style={[styles.tileLabel, { color: colors.text }]}>
          {SECTIONS[id].label}
        </Text>
        <SectionBadge id={id} />
      </View>
      <SectionTileIcon id={id} size={26} />
    </View>
  );
}

type TabBarProps = {
  /** The tab the screen belongs to. */
  current: TabId;
  /** The tab the screen itself is; none for a page inside one, whose tab leads back to its start. */
  page?: TabId;
  at: Arrangement;
  dragging: TabId | null;
  height: number;
  target: boolean;
};

/** Memoized, with its icons: every page has one mounted, and they'd all be drawn again with each switch. */
const TabBar = memo(function TabBar({ current, page, at, dragging, height, target }: TabBarProps) {
  const { colors } = useTheme();
  const openTab = useOpenTab();
  const frame = useTabFrame()!;
  const agents = useAgentOnMain();
  const focused = useIsFocused();
  // Only on a page already up: one that was built unseen would have its tabs fly in from the corner.
  const settled = useSettledFocus();
  const { width } = useWindowDimensions();
  const slot = (width - BAR_PADDING * 2) / at.tabs.length;
  // The agent's chat is on the chat's screen, and Home's when the Agent has no tab.
  const active = current === 'home' && agents && at.tabs.includes('agent') ? 'agent' : current;
  const index = at.tabs.indexOf(active);
  // Before the first frame, or the page would show in place and then come in.
  useLayoutEffect(() => {
    if (focused && index >= 0) arrive(active, index, page);
  }, [focused, active, index, page]);

  // The highlight keeps up with the tabs as they make room for one, or close up after it.
  const slotWidth = useSharedValue(slot);
  useEffect(() => slotWidth.set(withTiming(slot, { duration: 180 })), [slot, slotWidth]);
  const pill = Math.min(slot, TAB_MAX);
  const pillStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: BAR_PADDING + (highlight.get() + 0.5) * slotWidth.get() - pill / 2 }],
  }));

  const press = (id: TabId) => {
    if (frame.held() || id === (goingTo() ?? (page && active))) return;
    // Changed their mind before the other had opened.
    if (page && id === active) return stay(index, page);
    setOff({ id, index: at.tabs.indexOf(id), page: pageOfTab(id) }, { index, page }, () => openTab(id));
  };
  return (
    <View
      accessibilityRole="tablist"
      style={[
        styles.bar,
        { height, paddingBottom: height - BAR_HEIGHT, backgroundColor: colors.background, borderTopColor: target ? colors.accent : 'transparent' },
      ]}
    >
      <Animated.View
        pointerEvents="none"
        testID="tab-pill"
        style={[styles.pill, { width: pill, backgroundColor: colors.surface }, index < 0 && styles.hidden, pillStyle]}
      />
      {drawn(frame.saved.tabs, at.tabs).map(({ id, index }) => (
        <Animated.View
          key={id}
          layout={settled ? SETTLE : undefined}
          style={[styles.slot, { width: slot, left: BAR_PADDING + Math.max(index, 0) * slot }, id === dragging && styles.gone, index < 0 && styles.hidden]}
        >
          <Pressable
            onPress={() => press(id)}
            accessibilityRole="tab"
            accessibilityLabel={SECTIONS[id].label}
            aria-selected={id === active}
            {...(isFeature(id)
              ? {
                  accessibilityActions: [{ name: 'longpress', label: 'Pin options' }],
                  onAccessibilityAction: () => frame.showMenu(id, { x: 40, y: 400 }),
                  ...onRightClick((anchor) => !frame.held() && frame.showMenu(id, anchor)),
                }
              : null)}
            style={styles.tab}
          >
            <TabIcon id={id} index={index} />
            <View pointerEvents="none" style={styles.tabBadge}>
              <SectionBadge id={id} hidden={at.more} />
            </View>
          </Pressable>
        </Animated.View>
      ))}
    </View>
  );
});

/** Brightens and grows a little as the highlight reaches it, wherever that comes from. */
const TabIcon = memo(function TabIcon({ id, index }: { id: TabId; index: number }) {
  const { colors } = useTheme();
  const style = useAnimatedStyle(() => {
    const near = Math.max(0, 1 - Math.abs(highlight.get() - index));
    return { opacity: DIM + (1 - DIM) * near, transform: [{ scale: 0.94 + 0.06 * near }] };
  });
  return (
    <Animated.View style={style}>
      <SectionIcon id={id} size={24} color={colors.text} />
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  frame: { flex: 1 },
  lead: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  // What slides off the foot of a screen (the composer, when Find takes over) mustn't cross the bar.
  page: { flex: 1, overflow: 'hidden' },
  bar: {
    borderTopWidth: 1,
    // A held tab isn't a text selection.
    ...(Platform.OS === 'web' ? ({ userSelect: 'none', touchAction: 'none' } as unknown as ViewStyle) : null),
  },
  slot: { position: 'absolute', top: (BAR_HEIGHT - 46) / 2, alignItems: 'center' },
  hidden: { opacity: 0 },
  pill: { position: 'absolute', left: 0, top: (BAR_HEIGHT - 46) / 2, height: 44, borderRadius: 22 },
  tab: { width: '100%', maxWidth: TAB_MAX, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  tabBadge: { position: 'absolute', top: 2, left: '58%' },
  gone: { opacity: 0.2 },
  lifted: {
    position: 'absolute',
    left: 0,
    top: 0,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 12,
  },
  tileFace: { flex: 1, alignSelf: 'stretch', padding: 18, justifyContent: 'space-between', alignItems: 'flex-start' },
  tileTop: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 8 },
  tileLabel: { fontSize: 17, fontWeight: '600', flexShrink: 1 },
});
