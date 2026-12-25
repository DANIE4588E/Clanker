import Feather from '@expo/vector-icons/Feather';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { router } from 'expo-router';
import { useRef } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type ViewStyle } from 'react-native';
import Animated, { LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DesktopPageHeader, pageColumn } from '@/components/desktop/DesktopPage';
import { onRightClick, usePinMenu } from '@/components/PinMenu';
import { MenuBars, SectionBadge, SectionTileIcon } from '@/components/SectionIcon';
import { openSidebar } from '@/components/SidebarDrawer';
import { TileFace } from '@/components/TabFrame';
import { useSettledFocus, useTabFrame } from '@/components/tabFrameContext';
import { useWideLayout } from '@/lib/layout';
import { drawn, GRID, tileWidth, type FeatureId } from '@/lib/navLayout';
import { SECTIONS, useOpenTab } from '@/lib/sections';
import { useTheme } from '@/lib/theme';
import { useNav } from '@/store/nav';
import { useUI } from '@/store/ui';

/** The sections without a place of their own on the tab bar or, on a desktop, in the sidebar. */
export default function MoreScreen() {
  return useWideLayout() ? <DesktopMore /> : <PhoneMore />;
}

const SETTLE = LinearTransition.duration(180);
const GRID_TOP = 16;

/**
 * Tiles for what isn't on the tab bar. Holding one lifts it: drag it onto the bar to pin it there,
 * or around the page to reorder it; let go without dragging for the pin menu. The frame around the
 * page does the dragging (see TabFrame), as it has the bar too.
 */
function PhoneMore() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const openTab = useOpenTab();
  const { at, saved, dragging, setGrid, showMenu, held } = useTabFrame()!;
  // As with the bar's tabs, they only move on a page that's already up.
  const settled = useSettledFocus();
  // Where the tiles are, for the frame: the scroller's place in it, and how far it's scrolled.
  const place = useRef({ y: 0, height: 0, scroll: 0 });
  const report = () => {
    const { y, height, scroll } = place.current;
    setGrid({ top: y + GRID_TOP - scroll, from: y, to: y + height });
  };

  const open = (id: FeatureId) => {
    if (held()) return;
    // The agent's chat is on the chat's screen; the rest open over this page, and go back to it.
    if (id === 'agent') openTab(id);
    else router.push(SECTIONS[id].href);
  };
  const w = tileWidth(width);
  const rows = Math.ceil(at.more.length / 2);
  const circle = [styles.circle, { backgroundColor: colors.chrome, borderColor: colors.chromeBorder }];
  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <View style={[styles.header, { paddingTop: insets.top + 6 }]}>
        <Pressable onPress={openSidebar} hitSlop={6} accessibilityRole="button" accessibilityLabel="Open sidebar" style={({ pressed }) => [circle, pressed && styles.pressed]}>
          <MenuBars color={colors.text} />
        </Pressable>
        <Pressable onPress={() => router.push('/settings')} hitSlop={6} accessibilityRole="button" accessibilityLabel="Settings" style={({ pressed }) => [circle, pressed && styles.pressed]}>
          <Feather name="settings" size={20} color={colors.text} />
        </Pressable>
      </View>
      <ScrollView
        onLayout={(e) => {
          Object.assign(place.current, { y: e.nativeEvent.layout.y, height: e.nativeEvent.layout.height });
          report();
        }}
        onScroll={(e) => {
          place.current.scroll = e.nativeEvent.contentOffset.y;
          report();
        }}
        scrollEventThrottle={16}
        scrollEnabled={!dragging}
        contentContainerStyle={[styles.grid, { height: GRID_TOP * 2 + rows * (GRID.tile + GRID.gap) }]}
      >
        {drawn(saved.more, at.more).map(({ id, index }) => (
          <Animated.View
            key={id}
            layout={settled ? SETTLE : undefined}
            style={[
              styles.place,
              { width: w, left: GRID.side + (Math.max(index, 0) % 2) * (w + GRID.gap), top: GRID_TOP + Math.floor(Math.max(index, 0) / 2) * (GRID.tile + GRID.gap) },
              id === dragging && styles.gone,
              index < 0 && styles.hidden,
            ]}
          >
            <Pressable
              onPress={() => open(id)}
              accessibilityRole="button"
              accessibilityLabel={SECTIONS[id].label}
              accessibilityHint="Hold to pin or move it"
              accessibilityActions={[{ name: 'longpress', label: 'Pin options' }]}
              onAccessibilityAction={() => showMenu(id, { x: width / 2, y: 300 })}
              // A finger's hold in a browser is a right-click too, but that one is the frame's to answer.
              {...onRightClick((anchor) => !held() && showMenu(id, anchor))}
              style={({ pressed }) => [styles.tile, { backgroundColor: colors.surface, borderColor: colors.border }, pressed && { backgroundColor: colors.surfaceHover }]}
            >
              <TileFace id={id} />
            </Pressable>
          </Animated.View>
        ))}
      </ScrollView>
      <Pressable
        onPress={() => useUI.getState().searchSidebar()}
        accessibilityRole="search"
        accessibilityLabel="Search chats"
        style={({ pressed }) => [styles.search, { backgroundColor: colors.chrome, borderColor: colors.chromeBorder }, pressed && styles.pressed]}
      >
        <Feather name="search" size={20} color={colors.text} />
        <Text style={[styles.searchText, { color: colors.textSecondary }]}>Search chats</Text>
      </Pressable>
    </View>
  );
}

/** Every section with a line on what it's for; a right-click pins one to the sidebar or takes it out. */
function DesktopMore() {
  const { colors } = useTheme();
  const openTab = useOpenTab();
  const order = useNav((s) => s.order);
  const sidebar = useNav((s) => s.sidebar);
  const { show, menu } = usePinMenu();
  // The sidebar lists the projects themselves, and the Agent's row is only missing once it's unpinned.
  const shown = order.filter((id) => id !== 'projects' && !(id === 'agent' && sidebar.includes(id)));
  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <ScrollView contentContainerStyle={styles.wide}>
        <DesktopPageHeader title="More" subtitle="Right-click one to pin it to the side bar" />
        <View style={[pageColumn, styles.cards]}>
          {shown.map((id) => (
            <Pressable
              key={id}
              onPress={() => openTab(id)}
              onLongPress={(e) => show(id, { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY })}
              {...onRightClick((anchor) => show(id, anchor))}
              accessibilityRole="button"
              accessibilityLabel={SECTIONS[id].label}
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                styles.card,
                { borderColor: colors.border, backgroundColor: hovered || pressed ? colors.surfaceHover : colors.surface },
              ]}
            >
              <View style={styles.cardTop}>
                <SectionTileIcon id={id} size={24} />
                <SectionBadge id={id} />
                {sidebar.includes(id) && (
                  <MaterialCommunityIcons name="pin" size={15} color={colors.textTertiary} accessibilityLabel="Pinned to the side bar" style={styles.pin} />
                )}
              </View>
              <Text style={[styles.cardLabel, { color: colors.text }]}>{SECTIONS[id].label}</Text>
              <Text style={[styles.cardDetail, { color: colors.textSecondary }]}>{SECTIONS[id].detail}</Text>
            </Pressable>
          ))}
        </View>
      </ScrollView>
      {menu}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 14, paddingBottom: 8 },
  circle: { width: 46, height: 46, borderRadius: 23, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.6 },
  grid: {
    // A held tile isn't a text selection.
    ...(Platform.OS === 'web' ? ({ userSelect: 'none' } as unknown as ViewStyle) : null),
  },
  tile: { flex: 1, borderRadius: 26, borderWidth: StyleSheet.hairlineWidth },
  place: { position: 'absolute', height: GRID.tile },
  gone: { opacity: 0.2 },
  hidden: { opacity: 0 },
  search: {
    height: 50,
    marginHorizontal: GRID.side,
    marginTop: 8,
    marginBottom: 10,
    borderRadius: 25,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  searchText: { fontSize: 16 },
  wide: { paddingBottom: 48 },
  cards: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  card: { flexBasis: 220, flexGrow: 1, maxWidth: 340, minHeight: 132, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 18 },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 14 },
  pin: { marginLeft: 'auto' },
  cardLabel: { fontSize: 16, fontWeight: '600' },
  cardDetail: { fontSize: 13, lineHeight: 18, marginTop: 3 },
});
