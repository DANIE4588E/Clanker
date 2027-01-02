import { defaultShell } from '@/lib/terminals';
import { isDesktop } from '@/platform/desktop';
import Feather from '@expo/vector-icons/Feather';
import { usePathname } from 'expo-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BackHandler, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { Drawer } from 'react-native-drawer-layout';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { blurredDrawers, DrawerBackdrop } from '@/components/DrawerBackdrop';
import { ShareWorkbenchGesture } from '@/components/drawerGestures';
import { LineIcon } from '@/components/LineIcon';
import { useNativeSideChatAsk } from '@/lib/ask';
import { PANEL_MAX } from '@/lib/layout';
import { FOLD } from '@/lib/motion';
import { useTheme } from '@/lib/theme';
import { useUI } from '@/store/ui';
import { everyPane, useWorkbench, type WorkbenchTab } from '@/store/workbench';
import { BoardTab } from './BoardTab';
import { DetailsTab } from './DetailsTab';
import { FilesTab } from './FilesTab';
import { PlatformTab, terminalDetail } from './PlatformTab';
import { SideChatTab } from './SideChatTab';
import { SwarmBoardTab } from './SwarmBoardTab';
import { SubagentsTab } from './SubagentsTab';
import { WorkflowsTab } from './WorkflowsTab';
import { isWorkbenchPath, useBoardForScreen } from './screen';
import { closeTab, tabFileName, useScreenWorkspace } from './shared';

const tools = [
  ['files', 'folder', 'Files', 'Browse workspace files'],
  ['side', 'message-circle', 'Side chat', 'Ask without adding to the main chat'],
  ['agents', 'git-branch', 'Subagents', 'Follow delegated work'],
  ['board', 'trello', 'Kanban', 'Plan tasks and track progress'],
  ['swarm', 'users', 'Swarm board', 'Teams, tasks and shared board of /megaswarm'],
  ['workflows', 'sitemap', 'Workflows', 'Saved multi-step tasks and their runs'],
  ['details', 'bar-chart-2', 'Details', 'This chat’s context, cache and time'],
  ['browser', 'globe', 'Browser', 'Open a website'],
  ['terminal', 'terminal', 'Terminal', terminalDetail],
] as const;
// iOS can't run commands, so it has no terminal to offer.
const offered = tools.filter(([kind]) => kind !== 'terminal' || Platform.OS !== 'ios');

function title(tab: WorkbenchTab) {
  return tab.title || (tab.kind === 'file' ? tabFileName(tab) : undefined) || tools.find(([kind]) => kind === tab.kind)?.[2] || 'New tab';
}

function Button({ icon, label, onPress }: { icon: keyof typeof Feather.glyphMap; label: string; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={({ pressed }) => [styles.button, pressed && { backgroundColor: colors.surfaceHover }]}>
      <Feather name={icon} size={20} color={colors.text} style={icon === 'sidebar' && { transform: [{ scaleX: -1 }] }} />
    </Pressable>
  );
}

export function CompactToggle() {
  return <Button icon="sidebar" label="Open workbench" onPress={() => {
    Keyboard.dismiss();
    useWorkbench.getState().setOpen(true);
  }} />;
}

/** A narrow web window's workbench: a page over the screens, shown by the toggle. */
export function CompactWorkbench() {
  const path = usePathname();
  useBoardForScreen(path);
  const key = useWorkbench((s) => s.key);
  const open = useWorkbench((s) => s.open);
  return isWorkbenchPath(path) ? <Panel key={key} open={open} /> : null;
}

/**
 * A phone's workbench: a drawer on the right, the sidebar's mirror. It slides in with the screen
 * moving aside, from the toggle or a leftward swipe that starts on the right half of the screen,
 * and a swipe to the right (or a tap on the screen beside it) puts it away.
 */
export function WorkbenchDrawer({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const path = usePathname();
  useBoardForScreen(path);
  const key = useWorkbench((s) => s.key);
  const open = useWorkbench((s) => s.open);
  const here = isWorkbenchPath(path);
  // Held off like the sidebar's swipe (see its layout), and while the sidebar itself is open.
  const sidebarOpen = useUI((s) => s.drawerOpen);
  const effortOpen = useUI((s) => s.effortOpen);
  const webTouch = useUI((s) => s.webTouch);
  const hScrollTouch = useUI((s) => s.hScrollTouch);
  // Text selected in the chat offers "Ask in side chat", which opens this on the side chat.
  useNativeSideChatAsk();
  return (
    <Drawer
      open={here && open}
      onOpen={() => useWorkbench.getState().setOpen(true)}
      // Shut by leaving the chat (a page pushed over it) it stays open for coming back to.
      onClose={() => here && useWorkbench.getState().setOpen(false)}
      drawerPosition="right"
      drawerType={blurredDrawers ? 'front' : 'slide'}
      swipeEnabled={here && !sidebarOpen && !effortOpen && !webTouch && !hScrollTouch}
      swipeEdgeWidth={width / 2}
      drawerStyle={blurredDrawers ? { width, backgroundColor: 'transparent' } : { width: Math.min(width * 0.85, PANEL_MAX), backgroundColor: colors.background }}
      overlayStyle={{ backgroundColor: blurredDrawers ? 'transparent' : colors.overlay }}
      overlayAccessibilityLabel="Close workbench"
      renderDrawerContent={() => (here ? <Panel key={key} open={open} drawer /> : null)}
    >
      <ShareWorkbenchGesture>{children}</ShareWorkbenchGesture>
    </Drawer>
  );
}

/** The workbench's tabs and launcher; `drawer` when it's inside WorkbenchDrawer rather than over the screens. */
function Panel({ open, drawer }: { open: boolean; drawer?: boolean }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  // On an iPhone the launcher is a menu over the blurred chat, and an open tab a page that slides over it.
  const blurred = !!drawer && blurredDrawers;
  const { height } = useReanimatedKeyboardAnimation();
  const pad = useAnimatedStyle(() => ({ paddingBottom: Math.max(insets.bottom, -height.value) }));
  const root = useWorkbench((s) => s.root);
  const floats = useWorkbench((s) => s.floats);
  const focused = useWorkbench((s) => s.focused);
  const panes = everyPane({ root, floats });
  const pane = panes.find((p) => p.id === focused && p.active) ?? panes.find((p) => p.active);
  const tabs = panes.flatMap((p) => p.tabs.map((tab) => ({ tab, paneId: p.id })));
  const active = pane?.tabs.find((t) => t.id === pane.active);
  const [choosing, setChoosing] = useState(false);
  const launcher = choosing || !active || active.kind === 'new';
  const screen = useScreenWorkspace();

  // An iPhone's page: how far it has slid over the launcher, and the tab on it, kept while it slides away.
  const page = active?.kind === 'new' ? undefined : active;
  const slide = useSharedValue(launcher ? 0 : 1);
  const [pageId, setPageId] = useState(page?.id);
  if (page && page.id !== pageId) setPageId(page.id);
  // A tab closed from its page goes once the page is off the screen, not blank on its way there.
  const closing = useRef<WorkbenchTab | null>(null);
  useEffect(() => {
    if (!blurred) return;
    const gone = () => {
      if (closing.current) closeTab(closing.current);
      closing.current = null;
    };
    slide.set(
      withTiming(launcher ? 0 : 1, FOLD, (finished) => {
        'worklet';
        if (finished && launcher) scheduleOnRN(gone);
      })
    );
  }, [blurred, launcher, slide]);
  // The next opening is on the open tab again. Not until the drawer has shut, or the page would
  // slide back in as it goes.
  useEffect(() => {
    if (!blurred || open) return;
    const timer = setTimeout(() => setChoosing(false), 500);
    return () => clearTimeout(timer);
  }, [blurred, open]);
  const showPage = () => {
    closing.current = null;
    setChoosing(false);
  };

  const close = () => {
    Keyboard.dismiss();
    if (!blurred) setChoosing(false);
    useWorkbench.getState().setOpen(false);
  };
  useEffect(() => {
    if (!open) return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      if (choosing) setChoosing(false);
      else {
        Keyboard.dismiss();
        useWorkbench.getState().setOpen(false);
      }
      return true;
    });
    return () => listener.remove();
  }, [open, choosing]);

  // In a drawer it's drawn while shut too, so a swipe has something to bring in.
  if (!drawer && !open && !tabs.length) return null;
  const menu = (
    <ScrollView contentContainerStyle={styles.list}>
      {!!tabs.length && <Text style={[styles.label, { color: colors.textSecondary }]}>Open tabs</Text>}
      {tabs.map(({ tab, paneId }) => (
        <View key={tab.id} style={[styles.row, !blurred && active === tab && { backgroundColor: colors.surface }]}>
          <Pressable accessibilityRole="tab" accessibilityState={{ selected: active === tab }} style={styles.select}
            onPress={() => { useWorkbench.getState().activate(paneId, tab.id); showPage(); }}>
            <LineIcon name={tools.find(([kind]) => kind === tab.kind)?.[1] ?? 'file'} size={17} color={colors.textSecondary} />
            <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>{title(tab)}</Text>
          </Pressable>
          <Button icon="x" label={'Close ' + title(tab)} onPress={() => { closeTab(tab); if (tabs.length === 1) setChoosing(false); }} />
        </View>
      ))}
      <Text style={[styles.label, { color: colors.textSecondary }]} numberOfLines={1}>{screen?.label ?? 'Open a tool'}</Text>
      {offered.map(([kind, icon, label, detail]) => (
        <Pressable key={kind} accessibilityRole="button" onPress={async () => {
          const wb = useWorkbench.getState();
          if (kind === 'terminal' && isDesktop()) {
            const shell = await defaultShell();
            if (wb.key !== useWorkbench.getState().key || !useWorkbench.getState().open) return;
            wb.openTab({ kind, shell, cwd: screen?.workspace.dir.exists ? screen.workspace.dir.uri : '', remember: wb.key });
          } else {
            wb.openTab({ kind });
          }
          showPage();
        }} style={({ pressed }) => [styles.row, styles.tool, pressed && { backgroundColor: colors.surfaceHover }]}>
          <View style={[styles.tile, blurred ? styles.tileBare : { backgroundColor: colors.surface }]}><LineIcon name={icon} size={blurred ? 24 : 19} color={colors.text} /></View>
          <View style={styles.flex}>
            <Text style={[styles.name, { color: colors.text }, blurred && styles.nameBlurred]}>{label}</Text>
            <Text style={{ color: colors.textSecondary, fontSize: 13 }}>{detail}</Text>
          </View>
          {!blurred && <Feather name="chevron-right" size={16} color={colors.textTertiary} />}
        </Pressable>
      ))}
    </ScrollView>
  );
  const content = (tab: WorkbenchTab, paneId: string, visible: boolean) =>
    tab.kind === 'files' ? <FilesTab paneId={paneId} visible={visible} workspace={tab.workspace} />
      : tab.kind === 'board' ? <BoardTab />
      : tab.kind === 'swarm' ? <SwarmBoardTab />
      : tab.kind === 'workflows' ? <WorkflowsTab tab={tab} />
      : tab.kind === 'details' ? <DetailsTab visible={visible} />
      : tab.kind === 'agents' ? <SubagentsTab tab={tab} />
      : tab.kind === 'side' ? <SideChatTab visible={visible} />
      : tab.kind !== 'new' && <PlatformTab tab={tab} visible={visible} />;

  if (blurred) {
    const panelWidth = Math.min(width * 0.84, PANEL_MAX);
    const onPage = tabs.find(({ tab }) => tab.id === (page?.id ?? pageId))?.tab;
    // A file goes back to the Files it was opened from.
    const files = page?.kind === 'file' ? pane?.tabs.find((t) => t.kind === 'files') : undefined;
    const back = () => {
      Keyboard.dismiss();
      if (pane && files) useWorkbench.getState().activate(pane.id, files.id);
      else setChoosing(true);
    };
    const closePage = () => {
      if (!page) return;
      back();
      if (files) closeTab(page);
      else closing.current = page;
    };
    return (
      <View style={styles.flex}>
        <DrawerBackdrop side="right" panelWidth={panelWidth} closeLabel="Close workbench" onClose={close} />
        <PageSlide slide={slide} under shown={launcher} style={{ flex: 1, width: panelWidth, alignSelf: 'flex-end', paddingTop: insets.top, paddingBottom: insets.bottom }}>
          <View style={styles.header}>
            <Text numberOfLines={1} style={[styles.title, { color: colors.text }, styles.titleAlone, styles.titleBlurred]}>Workbench</Text>
          </View>
          {menu}
        </PageSlide>
        <PageSlide slide={slide} shown={!launcher} style={[StyleSheet.absoluteFill, styles.page, { backgroundColor: colors.background }]}>
          <Animated.View style={[styles.flex, { paddingTop: insets.top }, pad]}>
            <View style={[styles.header, styles.headerLine, { borderColor: colors.border }]}>
              <Button icon="chevron-left" label={files ? 'Back to files' : 'Back to workbench'} onPress={back} />
              <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>{onPage ? title(onPage) : ''}</Text>
              <Button icon="x" label="Close tab" onPress={closePage} />
            </View>
            {tabs.map(({ tab, paneId }) => (
              <TabPage key={tab.id} shown={tab === onPage} slide={slide} detail={tab.kind === 'file'}>
                {content(tab, paneId, open && !launcher && tab === page)}
              </TabPage>
            ))}
          </Animated.View>
        </PageSlide>
      </View>
    );
  }

  return (
    <Animated.View accessibilityViewIsModal={!drawer} style={[drawer ? styles.flex : [StyleSheet.absoluteFill, styles.panel],
      pad, { paddingTop: insets.top, backgroundColor: colors.background }, !drawer && !open && styles.hidden]}>
      <View style={[styles.header, styles.headerLine, { borderColor: colors.border }]}>
        {/* The drawer is shut by a swipe or a tap beside it, as the sidebar is: no close button. */}
        {(choosing || !drawer) && (
          <Button icon="arrow-left" label={choosing ? 'Back to tab' : 'Close workbench'} onPress={choosing ? () => setChoosing(false) : close} />
        )}
        <Text numberOfLines={1} style={[styles.title, { color: colors.text }, !choosing && drawer && styles.titleAlone]}>{launcher ? 'Workbench' : title(active)}</Text>
        {!launcher && <>
          <Button icon="plus" label="Add or switch tabs" onPress={() => { Keyboard.dismiss(); setChoosing(true); }} />
          <Button icon="x" label="Close tab" onPress={() => closeTab(active)} />
        </>}
      </View>
      {launcher && menu}
      {tabs.map(({ tab, paneId }) => {
        // Shown in a shut drawer too, so it's there as it slides in; `visible` (for refreshing and
        // focus) waits till it's open.
        const shown = (drawer || open) && !launcher && active === tab;
        return (
          <View key={tab.id} style={shown ? styles.flex : styles.hidden}>
            {content(tab, paneId, open && shown)}
          </View>
        );
      })}
    </Animated.View>
  );
}

/** One of the two layers of an iPhone's workbench: the page, coming in from the right, or the launcher `under` it, giving way. */
function PageSlide({ slide, under = false, shown, style, children }: { slide: SharedValue<number>; under?: boolean; shown: boolean; style: StyleProp<ViewStyle>; children: ReactNode }) {
  const { width } = useWindowDimensions();
  const move = useAnimatedStyle(
    () =>
      under
        ? { opacity: 1 - slide.value, transform: [{ translateX: -0.3 * width * slide.value }] }
        : { transform: [{ translateX: interpolate(slide.value, [0, 1], [width, 0]) }] },
    [under, width]
  );
  return (
    <Animated.View pointerEvents={shown ? 'auto' : 'none'} accessibilityElementsHidden={!shown} style={[style, move]}>
      {children}
    </Animated.View>
  );
}

/**
 * A tab on an iPhone's page. Changing tabs with the page already up (a file opened from Files, and
 * back), it slides in: a file from the right, what it was opened from out of the left.
 */
function TabPage({ shown, slide, detail, children }: { shown: boolean; slide: SharedValue<number>; detail: boolean; children: ReactNode }) {
  const { width } = useWindowDimensions();
  // Waits off to its side while hidden, so it's never seen in place before it slides.
  const away = useSharedValue(1);
  useEffect(() => {
    away.set(!shown ? 1 : slide.get() === 1 ? withTiming(0, FOLD) : 0);
  }, [shown, away, slide]);
  const move = useAnimatedStyle(() => ({ transform: [{ translateX: away.value * width * (detail ? 1 : -0.3) }] }), [width, detail]);
  return <Animated.View style={[shown ? styles.flex : styles.hidden, move]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({
  flex: { flex: 1, minHeight: 0 },
  hidden: { display: 'none' },
  panel: { zIndex: 16 },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 54, paddingHorizontal: 6 },
  headerLine: { borderBottomWidth: StyleSheet.hairlineWidth },
  page: { overflow: 'hidden' },
  titleBlurred: { fontSize: 28, fontWeight: '700', letterSpacing: -0.3 },
  tileBare: { width: 30 },
  nameBlurred: { fontSize: 18, lineHeight: 25 },
  title: { flex: 1, fontSize: 17, fontWeight: '600', marginLeft: 6 },
  // Lined up with the launcher's rows below it when there's no button before it.
  titleAlone: { marginLeft: 20 },
  button: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  list: { paddingHorizontal: 16, paddingBottom: 24, width: '100%', maxWidth: 560, alignSelf: 'center' },
  label: { fontSize: 13, fontWeight: '600', marginTop: 20, marginBottom: 8, marginLeft: 10 },
  row: { flexDirection: 'row', alignItems: 'center', borderRadius: 12, paddingLeft: 10 },
  select: { flex: 1, flexDirection: 'row', gap: 12, alignItems: 'center', minHeight: 46 },
  tool: { gap: 14, paddingVertical: 11, paddingRight: 10 },
  tile: { width: 38, height: 38, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  name: { flexShrink: 1, fontSize: 16, fontWeight: '500', lineHeight: 23 },
});
