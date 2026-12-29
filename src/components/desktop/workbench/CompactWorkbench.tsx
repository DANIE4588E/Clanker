import { defaultShell } from '@/lib/terminals';
import { isDesktop } from '@/platform/desktop';
import Feather from '@expo/vector-icons/Feather';
import { usePathname } from 'expo-router';
import { useEffect, useState, type ReactNode } from 'react';
import { BackHandler, Keyboard, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Drawer } from 'react-native-drawer-layout';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ShareWorkbenchGesture } from '@/components/drawerGestures';
import { LineIcon } from '@/components/LineIcon';
import { useNativeSideChatAsk } from '@/lib/ask';
import { PANEL_MAX } from '@/lib/layout';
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
      drawerType="slide"
      swipeEnabled={here && !sidebarOpen && !effortOpen && !webTouch && !hScrollTouch}
      swipeEdgeWidth={width / 2}
      drawerStyle={{ width: Math.min(width * 0.85, PANEL_MAX), backgroundColor: colors.background }}
      overlayStyle={{ backgroundColor: colors.overlay }}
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

  const close = () => {
    Keyboard.dismiss();
    setChoosing(false);
    useWorkbench.getState().setOpen(false);
  };
  useEffect(() => {
    if (!open) return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      if (choosing) setChoosing(false);
      else close();
      return true;
    });
    return () => listener.remove();
  }, [open, choosing]);

  // In a drawer it's drawn while shut too, so a swipe has something to bring in.
  if (!drawer && !open && !tabs.length) return null;
  return (
    <Animated.View accessibilityViewIsModal={!drawer} style={[drawer ? styles.flex : [StyleSheet.absoluteFill, styles.panel],
      pad, { paddingTop: insets.top, backgroundColor: colors.background }, !drawer && !open && styles.hidden]}>
      <View style={[styles.header, { borderColor: colors.border }]}>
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
      {launcher && (
        <ScrollView contentContainerStyle={styles.list}>
          {!!tabs.length && <Text style={[styles.label, { color: colors.textSecondary }]}>Open tabs</Text>}
          {tabs.map(({ tab, paneId }) => (
            <View key={tab.id} style={[styles.row, active === tab && { backgroundColor: colors.surface }]}>
              <Pressable accessibilityRole="tab" accessibilityState={{ selected: active === tab }} style={styles.select}
                onPress={() => { useWorkbench.getState().activate(paneId, tab.id); setChoosing(false); }}>
                <LineIcon name={tools.find(([kind]) => kind === tab.kind)?.[1] ?? 'file'} size={17} color={colors.textSecondary} />
                <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>{title(tab)}</Text>
              </Pressable>
              <Button icon="x" label={'Close ' + title(tab)} onPress={() => { closeTab(tab); if (tabs.length === 1) setChoosing(false); }} />
            </View>
          ))}
          <Text style={[styles.label, { color: colors.textSecondary }]} numberOfLines={1}>{screen?.label ?? 'Open a tool'}</Text>
          {tools.map(([kind, icon, label, detail]) => (
            <Pressable key={kind} accessibilityRole="button" onPress={async () => {
              const wb = useWorkbench.getState();
              if (kind === 'terminal' && isDesktop()) {
                const shell = await defaultShell();
                if (wb.key !== useWorkbench.getState().key || !useWorkbench.getState().open) return;
                wb.openTab({ kind, shell, cwd: screen?.workspace.dir.exists ? screen.workspace.dir.uri : '', remember: wb.key });
              } else {
                wb.openTab({ kind });
              }
              setChoosing(false);
            }} style={({ pressed }) => [styles.row, styles.tool, pressed && { backgroundColor: colors.surfaceHover }]}>
              <View style={[styles.tile, { backgroundColor: colors.surface }]}><LineIcon name={icon} size={19} color={colors.text} /></View>
              <View style={styles.flex}>
                <Text style={[styles.name, { color: colors.text }]}>{label}</Text>
                <Text style={{ color: colors.textSecondary, fontSize: 13 }}>{detail}</Text>
              </View>
              <Feather name="chevron-right" size={16} color={colors.textTertiary} />
            </Pressable>
          ))}
        </ScrollView>
      )}
      {tabs.map(({ tab, paneId }) => {
        // Shown in a shut drawer too, so it's there as it slides in; `visible` (for refreshing and
        // focus) waits till it's open.
        const shown = (drawer || open) && !launcher && active === tab;
        const visible = open && shown;
        return (
          <View key={tab.id} style={shown ? styles.flex : styles.hidden}>
            {tab.kind === 'files' ? <FilesTab paneId={paneId} visible={visible} workspace={tab.workspace} />
              : tab.kind === 'board' ? <BoardTab />
              : tab.kind === 'swarm' ? <SwarmBoardTab />
              : tab.kind === 'workflows' ? <WorkflowsTab tab={tab} />
              : tab.kind === 'details' ? <DetailsTab visible={visible} />
              : tab.kind === 'agents' ? <SubagentsTab tab={tab} />
              : tab.kind === 'side' ? <SideChatTab visible={visible} />
              : tab.kind !== 'new' && <PlatformTab tab={tab} visible={visible} />}
          </View>
        );
      })}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minHeight: 0 },
  hidden: { display: 'none' },
  panel: { zIndex: 16 },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 54, paddingHorizontal: 6, borderBottomWidth: StyleSheet.hairlineWidth },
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
