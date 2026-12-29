import { CompactToggle } from './CompactWorkbench';
import Feather from '@expo/vector-icons/Feather';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { router, usePathname } from 'expo-router';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type HostInstance, type ViewStyle } from 'react-native';
import { create } from 'zustand';
import { LineIcon } from '@/components/LineIcon';
import { ContextMenu, type MenuAnchor, type MenuItem } from '@/components/ContextMenu';
import { fileKind } from '@/components/FileIcon';
import { isDialogPath, useWideLayout } from '@/lib/layout';
import { useTheme } from '@/lib/theme';
import { closeTerminal, shellName, terminalOwner, terminalSessions, defaultShell } from '@/lib/terminals';
import { desktopConfig, isDesktop } from '@/platform/desktop';
import { hasNativeBrowser, invoke } from '@/platform/tauri';
import { useChats } from '@/store/chats';
import { useProjects } from '@/store/projects';
import { isWorkbenchPath, useBoardForScreen } from './screen';
import {
  allWorkbenchTabs,
  panesOf,
  paneWithTab,
  useWorkbench,
  WORKBENCH_MAX,
  WORKBENCH_MIN,
  WORKBENCH_WIDTH,
  type DockZone,
  type FloatPane,
  type FloatRect,
  type LayoutNode,
  type PaneNode,
  type SplitNode,
  type WorkbenchTab,
} from '@/store/workbench';
import { BrowserTab } from './BrowserTab';
import { DetailsTab } from './DetailsTab';
import { FilesTab, IconButton } from './FilesTab';
import { FileTab } from './FileTab';
import { HostedFileTab } from './HostedFileTab';
import { SideChatTab } from './SideChatTab';
import { SwarmBoardTab } from './SwarmBoardTab';
import { SubagentsTab } from './SubagentsTab';
import { BoardTab } from './BoardTab';
import { WorkflowsTab } from './WorkflowsTab';
import { browserLabel, closePane, closeTab, displayPath, nameOf, tabFileName, tabFilePath, useCover, useCovered, useScreenWorkspace } from './shared';
import { TerminalTab } from './TerminalTab';

const SLIDE_MS = 240;
const SLIDE_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';
const reduceMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max);
/** The modifier the user's system calls Ctrl in shortcut hints: Cmd on macOS. */
const modKey = () => (desktopConfig()?.os === 'macos' ? 'Cmd' : 'Ctrl');

/**
 * Where a new terminal starts and whose folder memory it feeds: the screen's workspace folder, which
 * the host trades for the folder this chat or project's terminals were last working in, if any.
 */
function useTerminalStart() {
  const screen = useScreenWorkspace();
  const remember = useWorkbench((s) => s.key);
  return useCallback(() => {
    try {
      return { cwd: screen && screen.workspace.dir.exists ? screen.workspace.dir.uri : '', remember };
    } catch {
      // A workspace folder that has gone: the host starts the shell wherever it starts things.
      return { cwd: '', remember };
    }
  }, [screen, remember]);
}

type TerminalStart = ReturnType<ReturnType<typeof useTerminalStart>>;

function newTerminal(shell: string, at: TerminalStart, pane?: string) {
  useWorkbench.getState().openTab({ kind: 'terminal', shell, cwd: at.cwd, remember: at.remember }, pane);
}

function newBrowser(pane?: string) {
  useWorkbench.getState().openTab({ kind: 'browser' }, pane);
}

/**
 * The desktop app's sidebar on the right (DesktopShell mounts it in the desktop app only): the files of what's on screen, files opened from them,
 * browsers and terminals, in panes that split. Each chat has its own, folded away until opened
 * there (its toggle is in the chat's top bar, or Ctrl+Alt+B, Cmd+Alt+B on macOS); pinned tabs show in every chat's,
 * and while there are any an open sidebar stays open from chat to chat.
 * Terminals keep running while their chat's workbench is folded or another chat is on screen.
 */
export function Workbench({ max }: { max: number }) {
  const { colors } = useTheme();
  const path = usePathname();
  const besideChat = useBesideChat(path);
  useBoardForScreen(path, true);
  const open = useWorkbench((s) => s.open) && besideChat;
  const dragged = useWorkbench((s) => s.width);
  const root = useWorkbench((s) => s.root);
  const board = useWorkbench((s) => s.key);
  const width = clamp(dragged ?? WORKBENCH_WIDTH, WORKBENCH_MIN, Math.max(WORKBENCH_MIN, Math.min(WORKBENCH_MAX, max)));
  // Built the first time it opens, then kept.
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  const [resizing, setResizing] = useState(false);
  const slide = !resizing && !reduceMotion();
  const start = useTerminalStart();

  useWorkbenchShortcuts(start, besideChat && !isDialogPath(path));
  useCleanup();

  // The same element while only the width changes (`max` moves with every frame of a sidebar
  // drag), so a resize doesn't re-render every pane.
  const content = useMemo(
    () =>
      mounted && (
        <>
          <Header />
          <View style={styles.flex}>
            {/* Built afresh for each chat's: terminals reattach and browsers come back as they were. */}
            <Layout key={board} node={root} shown={open} />
          </View>
        </>
      ),
    [mounted, board, root, open]
  );

  return (
    <View
      {...({ inert: open ? undefined : true } as object)}
      aria-hidden={!open}
      style={[
        styles.slot,
        { width: open ? width : 0 },
        slide && ({ transitionProperty: 'width', transitionDuration: `${SLIDE_MS}ms`, transitionTimingFunction: SLIDE_EASE } as unknown as ViewStyle),
      ]}
    >
      <View style={styles.clip}>
        <View
          {...({ dataSet: { wbSidebar: '' } } as object)}
          style={[styles.panel, { width, backgroundColor: colors.background, borderLeftColor: colors.border }]}
        >
          {content}
        </View>
      </View>
      {open && <EdgeHandle width={width} max={max} onDragging={setResizing} />}
      {/* Dimmed with the rest of the window while a page shows as a dialog (see DesktopShell). */}
      {open && isDialogPath(path) && (
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
          accessibilityLabel="Close"
          style={[StyleSheet.absoluteFill, styles.dim, { backgroundColor: colors.overlay }]}
        />
      )}
    </View>
  );
}

/**
 * Whether the workbench belongs on screen: only beside a chat or a project. Elsewhere (settings,
 * library...) it steps aside, still open for when a chat is back. A page shown as a dialog keeps
 * what's under it.
 */
function useBesideChat(path: string) {
  const [besideChat, setBesideChat] = useState(() => isWorkbenchPath(path));
  if (!isDialogPath(path) && isWorkbenchPath(path) !== besideChat) setBesideChat(isWorkbenchPath(path));
  return besideChat;
}

/**
 * Ctrl+Alt+B shows or hides the workbench. While it's beside a chat (`active`), Ctrl+T opens an empty
 * tab in it, Ctrl+B a new browser and Ctrl+` a new terminal. On macOS all are Cmd combos. At a Mac,
 * Option+B puts '∫' in e.key, so the toggle goes by e.code too.
 */
function useWorkbenchShortcuts(start: () => TerminalStart, active: boolean) {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mac = desktopConfig()?.os === 'macos';
    const onKey = (e: KeyboardEvent) => {
      const wb = useWorkbench.getState();
      if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && (e.key.toLowerCase() === 'b' || e.code === 'KeyB')) {
        e.preventDefault();
        wb.toggle();
        return;
      }
      if (e.altKey || e.shiftKey) return;
      // Ctrl+T and Ctrl+B edit text and drive the shell on a Mac, so there only Cmd counts.
      const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      // By the letter typed, or the key's place on a layout without Latin letters.
      const letter = (l: string) => e.key.toLowerCase() === l || (!/^[a-z]$/i.test(e.key) && e.code === `Key${l.toUpperCase()}`);
      const kind =
        (e.ctrlKey || e.metaKey) && (e.key === '`' || e.code === 'Backquote')
          ? 'terminal'
          : mod && letter('t')
            ? 'new'
            : mod && letter('b')
              ? 'browser'
              : null;
      if (!kind) return;
      // Stopped here, or a terminal with the keyboard would send the key to its shell too.
      e.preventDefault();
      e.stopPropagation();
      // A key held down opens one tab, not one for each repeat.
      if (!active || e.repeat) return;
      const pane = dockedFocus().id;
      if (kind === 'new') wb.openTab({ kind: 'new' }, pane);
      else if (kind === 'browser') newBrowser(pane);
      else void defaultShell().then((shell) => newTerminal(shell, start(), pane));
    };
    // Captured on the way down: react-native-web's text inputs stop keydown from bubbling past them.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [start, active]);
}

/**
 * After the page reloads, the host may still run terminals and browsers no tab knows of (their tab
 * was closed while the page was gone); those end.
 */
function useCleanup() {
  useEffect(() => {
    if (!isDesktop()) return;
    const tabs = allWorkbenchTabs();
    const sessions = new Set(tabs.map((t) => t.session).filter(Boolean));
    void terminalSessions()
      .then((all) => all.filter((s) => (s.owner ?? '') === terminalOwner() && !sessions.has(s.id)).forEach((s) => void closeTerminal(s.id)))
      .catch(() => {});
    if (hasNativeBrowser()) {
      const labels = tabs.filter((t) => t.kind === 'browser').map((t) => browserLabel(t.id));
      void invoke('browser_keep', { labels }).catch(() => {});
    }
  }, []);
}

/** The sidebar's pane last focused: what the sidebar's own buttons open in, never a floating one. */
function dockedFocus() {
  const wb = useWorkbench.getState();
  const panes = panesOf(wb.root);
  return [wb.focused, ...wb.recent].map((id) => panes.find((p) => p.id === id)).find(Boolean) ?? panes[0];
}

function Header() {
  const { colors } = useTheme();
  const screen = useScreenWorkspace();

  const splitFocused = (dir: 'row' | 'column') => useWorkbench.getState().split(dockedFocus().id, dir);

  // Where the files of what's on screen live: its own folder on this computer, or the app's storage.
  let where = 'Tools for this chat';
  if (screen?.host) where = `Files on ${screen.host.name}`;
  else if (screen) {
    try {
      where = screen.workspace.external ? displayPath(screen.workspace.dir.uri) : screen.projectId ? 'Project files, stored in the app' : 'Chat files, stored in the app';
    } catch {
      where = '';
    }
  }

  return (
    <View style={[styles.header, { borderBottomColor: colors.border, backgroundColor: colors.sidebar }]}>
      <View style={[styles.badge, { backgroundColor: colors.surface }]}>
        <Feather name={!screen ? 'tool' : screen.host ? 'monitor' : screen.workspace.external || screen.projectId ? 'folder' : 'message-square'} size={14} color={colors.textSecondary} />
      </View>
      <View style={styles.headerTexts} {...({ title: where } as object)}>
        <Text numberOfLines={1} style={[styles.headerTitle, { color: colors.text }]}>
          {screen?.label ?? 'Workbench'}
        </Text>
        {!!where && (
          <Text numberOfLines={1} style={[styles.headerSub, { color: colors.textTertiary }]}>
            {where}
          </Text>
        )}
      </View>
      {/* Where it goes, then the sidebar itself, each its own group. */}
      <View style={styles.group}>
        <IconButton icon="columns" label="Split right" onPress={() => splitFocused('row')} />
        {/* The same two columns, turned to lie one above the other. */}
        <View style={styles.rotated}>
          <IconButton icon="columns" label="Split down" onPress={() => splitFocused('column')} />
        </View>
      </View>
      <View style={[styles.divider, { backgroundColor: colors.border }]} />
      <View style={styles.mirrored}>
        <IconButton icon="sidebar" label={`Hide sidebar (${modKey()}+Alt+B)`} onPress={() => useWorkbench.getState().setOpen(false)} />
      </View>
    </View>
  );
}

function Layout({ node, shown }: { node: LayoutNode; shown: boolean }) {
  if (node.type === 'pane') return <Pane pane={node} shown={shown} />;
  return <Split node={node} shown={shown} />;
}

function Split({ node, shown }: { node: SplitNode; shown: boolean }) {
  const { colors } = useTheme();
  const box = useRef<HostInstance>(null);
  const [dragging, setDragging] = useState(false);
  const row = node.dir === 'row';

  const onPointerDown = (e: { nativeEvent: unknown }) => {
    const down = e.nativeEvent as PointerEvent;
    if (down.button !== 0) return;
    down.preventDefault();
    const el = box.current as unknown as HTMLElement | null;
    const rect = el?.getBoundingClientRect();
    if (!rect) return;
    setDragging(true);
    const body = document.body.style;
    const before = { cursor: body.cursor, userSelect: body.userSelect };
    body.cursor = row ? 'col-resize' : 'row-resize';
    body.userSelect = 'none';
    // Iframes would swallow the pointer as it crosses them.
    const shield = document.createElement('div');
    Object.assign(shield.style, { position: 'fixed', inset: '0', zIndex: '9999', cursor: body.cursor });
    document.body.appendChild(shield);
    let ratio = node.ratio;
    const move = (m: PointerEvent) => {
      ratio = row ? (m.clientX - rect.left) / rect.width : (m.clientY - rect.top) / rect.height;
      useWorkbench.getState().setRatio(node.id, ratio);
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      shield.remove();
      body.cursor = before.cursor;
      body.userSelect = before.userSelect;
      setDragging(false);
      useWorkbench.getState().setRatio(node.id, ratio, true);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  return (
    <View ref={box} style={[styles.flex, { flexDirection: row ? 'row' : 'column' }]}>
      <View style={{ flexGrow: node.ratio, flexShrink: 1, flexBasis: 0, minWidth: 0, minHeight: 0 }}>
        <Layout node={node.a} shown={shown} />
      </View>
      <View style={[row ? styles.dividerV : styles.dividerH, { backgroundColor: dragging ? colors.accent : colors.border }]}>
        {/* Wider than the line it draws, so it's easy to catch. */}
        <View
          onPointerDown={onPointerDown}
          {...({ onDoubleClick: () => useWorkbench.getState().setRatio(node.id, 0.5, true), title: 'Drag to resize. Double-click to even out.' } as object)}
          style={[row ? styles.grabV : styles.grabH, { cursor: row ? 'col-resize' : 'row-resize' } as unknown as ViewStyle]}
        />
      </View>
      <View style={{ flexGrow: 1 - node.ratio, flexShrink: 1, flexBasis: 0, minWidth: 0, minHeight: 0 }}>
        <Layout node={node.b} shown={shown} />
      </View>
    </View>
  );
}

/** The chat a pinned tab was pinned in, as its workbench's key. */
const originOf = (tab: WorkbenchTab) => useWorkbench.getState().pinned.find((t) => t.id === tab.id)?.origin ?? tab.origin;

/** What to call a chat by its workbench's key (see boardKey), and whether it's gone. */
function board(key: string): { name: string; gone: boolean } {
  const [kind, a, b] = key.split(':');
  const chat = kind === 'chat' ? useChats.getState().conversations[a] : undefined;
  const project = useProjects.getState().projects[kind === 'project' ? a : kind === 'new' && a === 'project' ? b : ''];
  if (kind === 'chat') return { name: chat?.title ?? 'a deleted chat', gone: !chat };
  if (kind === 'project') return { name: project?.name ?? 'a deleted project', gone: !project };
  if (kind === 'new' && a === 'project') return { name: `a new chat in ${project?.name ?? 'a deleted project'}`, gone: !project };
  return { name: 'a new chat', gone: false };
}

/** Where unpinning a tab here sends it: nowhere (it stays), or back to the chat it was pinned in. */
function unpinsTo(tab: WorkbenchTab) {
  const origin = originOf(tab);
  return origin && origin !== useWorkbench.getState().key ? origin : null;
}

/** Pins or unpins a tab. One whose own chat was deleted has nowhere to go back to: it closes. */
function setTabPinned(tab: WorkbenchTab, on: boolean, screen: string | null) {
  const home = on ? null : unpinsTo(tab);
  if (home && board(home).gone) return closeTab(tab);
  useWorkbench.getState().setPinned(tab.id, on, screen);
}

/** What unpinning does, said on its button and menu item. */
function unpinLabel(tab: WorkbenchTab) {
  const home = unpinsTo(tab);
  if (!home) return 'Unpin';
  const { name, gone } = board(home);
  return gone ? 'Unpin and close (its chat was deleted)' : `Unpin: back to “${name}” only`;
}

/** What to call a workspace by its key: its chat's title or its project's name. */
function workspaceName(key: string) {
  const [kind, id] = key.split(':');
  if (kind === 'chat') return useChats.getState().conversations[id]?.title ?? 'A deleted chat';
  if (kind === 'project') return useProjects.getState().projects[id]?.name ?? 'A deleted project';
  return 'Older chats';
}

function tabTitle(tab: WorkbenchTab) {
  switch (tab.kind) {
    case 'files':
      return tab.workspace ? `Files · ${workspaceName(tab.workspace)}` : 'Files';
    case 'file':
      return tabFileName(tab);
    case 'browser': {
      if (tab.title) return tab.title;
      try {
        return tab.url && tab.url !== 'about:blank' ? new URL(tab.url).host || tab.url : 'New tab';
      } catch {
        return tab.url ?? 'New tab';
      }
    }
    case 'terminal': {
      const folder = tab.cwd ? nameOf(tab.cwd) : '';
      return folder ? `${shellName(tab.shell)} · ${folder}` : shellName(tab.shell);
    }
    case 'side':
      return 'Side chat';
    case 'agents':
      return 'Subagents';
    case 'board':
      return 'Kanban';
    case 'swarm':
      return 'Swarm board';
    case 'workflows':
      return 'Workflows';
    case 'details':
      return 'Details';
    case 'new':
      return 'New tab';
  }
}

function TabIcon({ tab, color }: { tab: WorkbenchTab; color: string }) {
  if (tab.kind === 'file') {
    const kind = fileKind(tabFileName(tab));
    return <MaterialCommunityIcons name={kind.icon} size={15} color={kind.color} />;
  }
  if (tab.kind === 'terminal') {
    return <MaterialCommunityIcons name={tab.shell === 'powershell' ? 'powershell' : tab.shell === 'cmd' ? 'console-line' : 'bash'} size={15} color={color} />;
  }
  if (tab.kind === 'browser' && tab.driven) return <MaterialCommunityIcons name="robot-outline" size={15} color={color} />;
  const icon = tab.kind === 'files' ? 'folder' : tab.kind === 'new' ? 'plus' : tab.kind === 'side' ? 'message-circle' : tab.kind === 'agents' ? 'git-branch' : tab.kind === 'board' ? 'trello' : tab.kind === 'swarm' ? 'users' : tab.kind === 'workflows' ? 'sitemap' : tab.kind === 'details' ? 'bar-chart-2' : 'globe';
  return <LineIcon name={icon} size={13} color={color} />;
}

/**
 * A pane of tabs, in the sidebar or, with `float` (its window's id), floating. `layer`: its
 * window's place among the floating ones, bottom first, for the browsers to know what's over them.
 */
/**
 * A tab in flight while it's dragged (see a pane's startTabDrag): the tab, the pointer, and where
 * letting go would land it. Transient — nothing here persists. TabDragLayer draws it.
 */
type TabDrop = {
  pane?: string;
  zone: DockZone;
  /** Position among the target strip's tabs, when the drop is a place in one. */
  index?: number;
  /** Docks into the folded sidebar, as the dock button docks a window. */
  dock?: boolean;
  /** Where it would land, tinted; absent when `caret` shows a strip position instead. */
  rect?: FloatRect;
  caret?: { x: number; y: number; h: number };
};

const useTabDrag = create<{
  tab: WorkbenchTab | null;
  x: number;
  y: number;
  drop: TabDrop | null;
  /** The pointer moved with `tab` in hand: recompute where letting go would drop it. */
  move: (tab: WorkbenchTab, x: number, y: number) => void;
  reset: () => void;
}>((set) => ({
  tab: null,
  x: 0,
  y: 0,
  drop: null,
  move: (tab, x, y) => set({ tab, x, y, drop: tabDropAt(x, y) }),
  reset: () => set({ tab: null, drop: null }),
}));

/** The topmost element under (px, py) inside a `sel` match; the drag's tracking shield is skipped. */
function underPointer(px: number, py: number, sel: string): HTMLElement | null {
  for (const el of document.elementsFromPoint(px, py)) {
    if (el instanceof HTMLElement) {
      const hit = el.closest<HTMLElement>(sel);
      if (hit) return hit;
    }
  }
  return null;
}

/** Where a window dragged out at (px, py) opens: a fair size, centred on the pointer. */
function newFloatRect(px: number, py: number): FloatRect {
  const W = window.innerWidth;
  const H = window.innerHeight;
  return fitFloat({ x: px - 280, y: py - 230, w: 560, h: 460 }, W, H);
}

/**
 * Where a tab dragged with the pointer at (px, py) would land: a place in the tab strip under it
 * (of the sidebar or a floating window); in a floating window's body, joining its tabs; otherwise
 * wherever a dragged window docks (see dockTargetAt), joining or splitting a sidebar pane; over
 * nothing dockable at all, in a floating window of its own.
 */
function tabDropAt(px: number, py: number): TabDrop {
  const strip = underPointer(px, py, '[data-wb-strip]');
  if (strip) {
    const tabs = [...strip.querySelectorAll<HTMLElement>('[data-wb-tab]')];
    // Before the first tab whose middle the pointer has passed; past the last, at the end.
    let i = tabs.length;
    for (let n = 0; n < tabs.length; n++) {
      const r = tabs[n].getBoundingClientRect();
      if (px < r.left + r.width / 2) {
        i = n;
        break;
      }
    }
    const r = (tabs[Math.min(i, tabs.length - 1)] ?? strip).getBoundingClientRect();
    return {
      pane: strip.dataset.wbStrip ?? '',
      zone: 'center',
      index: i,
      caret: { x: i < tabs.length ? r.left : tabs.length ? r.right : r.left + 8, y: r.top, h: r.height },
    };
  }
  const win = underPointer(px, py, '[data-wb-f-pane]');
  if (win?.dataset.wbFPane) {
    const r = win.getBoundingClientRect();
    return { pane: win.dataset.wbFPane, zone: 'center', rect: { x: r.left, y: r.top, w: r.width, h: r.height } };
  }
  const dock = dockTargetAt(px, py);
  if (dock?.pane) return { pane: dock.pane, zone: dock.zone, rect: dock.rect };
  // The folded sidebar's edge comes back with no pane: dockTab's own place, opening the sidebar.
  if (dock) return { zone: 'center', rect: dock.rect, dock: true };
  return { zone: 'center', rect: newFloatRect(px, py) };
}

/** The ghost of a dragged tab under the pointer, and the place letting go would drop it. */
function TabDragLayer() {
  const { colors, scheme } = useTheme();
  const tab = useTabDrag((s) => s.tab);
  const x = useTabDrag((s) => s.x);
  const y = useTabDrag((s) => s.y);
  const drop = useTabDrag((s) => s.drop);
  if (!tab || !drop) return null;
  return (
    <>
      {drop.rect && <DockPreview rect={drop.rect} />}
      {drop.caret && (
        <View
          pointerEvents="none"
          style={[styles.dropCaret, { left: drop.caret.x - 2, top: drop.caret.y, height: drop.caret.h, backgroundColor: colors.accent }]}
        />
      )}
      <View
        pointerEvents="none"
        style={[
          styles.dragChip,
          {
            left: Math.min(x + 14, window.innerWidth - 250),
            top: y + 16,
            backgroundColor: scheme === 'dark' ? colors.surface : colors.background,
            borderColor: colors.popoverBorder,
          },
        ]}
      >
        <TabIcon tab={tab} color={colors.textSecondary} />
        <Text numberOfLines={1} style={[styles.dragChipText, { color: colors.text }]}>
          {tabTitle(tab)}
        </Text>
      </View>
    </>
  );
}

function Pane({ pane, shown, float, layer }: { pane: PaneNode; shown: boolean; float?: string; layer?: number }) {
  const { colors, scheme } = useTheme();
  const box = useRef<HostInstance>(null);
  const focused = useWorkbench((s) => s.focused === pane.id);
  const split = useWorkbench((s) => s.root.type === 'split');
  // More than one pane on screen: the focused one shows it.
  const many = useWorkbench((s) => s.root.type === 'split' || s.floats.length > 0);
  const covered = useCovered();
  const start = useTerminalStart();
  // With where a window taken out of the pane would open, as it was when the menu opened.
  const [tabMenu, setTabMenu] = useState<{ anchor: MenuAnchor; tab: WorkbenchTab; spot: FloatRect } | null>(null);
  useCover(!!tabMenu);
  const strip = useRef<HostInstance>(null);
  const [tabWidth, setTabWidth] = useState(200);
  // The tab under the pointer. A Pressable's own `hovered` ends while one nested in it is hovered,
  // which would hide a tab's other button, and move this one, as the pointer reached it.
  const [hoveredTab, setHoveredTab] = useState<string | null>(null);
  useLayoutEffect(() => {
    const el = strip.current as unknown as HTMLElement | null;
    el?.querySelector('[data-wb-tab][aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [pane.active, pane.tabs, tabWidth]);

  // With no workspace, pin the explorer itself rather than a specific folder.
  const screen = useScreenWorkspace()?.workspace.key ?? null;
  // Named after the chat or project they show, so renamed with it.
  useChats((s) => pane.tabs.map((t) => (t.workspace ? s.conversations[t.workspace.split(':')[1]]?.title : '')).join('\n'));
  useProjects((s) => pane.tabs.map((t) => (t.workspace ? s.projects[t.workspace.split(':')[1]]?.name : '')).join('\n'));
  // The current tab stands up off the strip: the page's colour in a light theme, a raised grey in a dark one.
  const chip = scheme === 'dark' ? colors.surface : colors.background;
  // A hovered tab only hints at that, never brighter than the current one.
  const hover = scheme === 'dark' ? colors.chrome : colors.surfaceHover;

  // From an empty tab these fill it in place (see openTab).
  // Files, the side chat, the subagents, the workflows and the details open once per chat.
  const openOnce = (kind: 'files' | 'side' | 'agents' | 'board' | 'swarm' | 'workflows' | 'details') => () => {
    const wb = useWorkbench.getState();
    const empty = pane.tabs.find((t) => t.id === pane.active && t.kind === 'new');
    const shown = wb.openTab({ kind }, pane.id);
    // It was already open elsewhere and is shown there: the empty tab has no use left.
    if (empty && shown !== empty.id && paneWithTab(useWorkbench.getState(), empty.id)) wb.removeTab(empty.id);
  };
  const open = {
    files: openOnce('files'),
    side: openOnce('side'),
    agents: openOnce('agents'),
    board: openOnce('board'),
    swarm: openOnce('swarm'),
    workflows: openOnce('workflows'),
    details: openOnce('details'),
    browser: () => newBrowser(pane.id),
    terminal: () => void defaultShell().then((s) => newTerminal(s, start(), pane.id)),
  };

  // Where a window taken out of this pane opens.
  const spot = () => floatSpot(box.current as unknown as HTMLElement | null);

  /**
   * Pressing a tab starts a possible drag: past a small threshold a ghost of it follows the
   * pointer to where letting go would drop it (see tabDropAt): a new place in some pane's strip,
   * a new half of a split pane, another window's tabs, or a floating window of its own. Let go
   * before the threshold and it's just a click, which the strip's own press still handles.
   */
  const startTabDrag = (e: unknown, tab: WorkbenchTab) => {
    // Views get the pointer event wrapped, forwarded props raw: take whichever this is.
    const down = (e as { nativeEvent?: PointerEvent }).nativeEvent ?? (e as PointerEvent);
    if (down.button !== 0 || (down.pointerType && down.pointerType !== 'mouse')) return;
    // The buttons inside a tab are pressed, not dragged.
    if (down.target instanceof Element && down.target.closest('[role="button"]')) return;
    const sx = down.clientX;
    const sy = down.clientY;
    const body = document.body.style;
    const before = { cursor: body.cursor, userSelect: body.userSelect };
    // Everything that would swallow the tab's own press — a shield over the page, the cursor —
    // starts only when the drag starts, so a plain click (pointerup under the threshold) never
    // meets any of it. Unlike trackPointer, which takes them from the first press.
    let shield: HTMLElement | null = null;
    // Hides the native browsers, so the drop previews show.
    let release: (() => void) | null = null;
    // The pointer reports far more often than the screen paints, and each drop recomputes
    // (which measures the page): keep only the last position and redraw once a frame.
    let at: { x: number; y: number } | null = null;
    let frame = 0;
    const paint = () => {
      frame = 0;
      const m = at!;
      at = null;
      if (!shield) {
        if (Math.hypot(m.x - sx, m.y - sy) < 6) return;
        shield = document.createElement('div');
        Object.assign(shield.style, { position: 'fixed', inset: '0', zIndex: '9999', cursor: 'grabbing' });
        document.body.appendChild(shield);
        body.cursor = 'grabbing';
        body.userSelect = 'none';
        release = useWorkbench.getState().cover();
      }
      useTabDrag.getState().move(tab, m.x, m.y);
    };
    const onMove = (m: PointerEvent) => {
      at = { x: m.clientX, y: m.clientY };
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const onEnd = (event: PointerEvent | FocusEvent) => {
      window.removeEventListener('blur', onEnd);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      cancelAnimationFrame(frame);
      shield?.remove();
      body.cursor = before.cursor;
      body.userSelect = before.userSelect;
      release?.();
      // Under the threshold it was only a click; the tab's own press still handles it.
      if (!shield) return;
      const drop = event.type === 'pointerup' && 'clientX' in event ? tabDropAt(event.clientX, event.clientY) : null;
      useTabDrag.getState().reset();
      const wb = useWorkbench.getState();
      if (drop?.dock) wb.dockTab(tab.id);
      else if (drop?.pane) wb.moveTab(tab.id, drop.pane, drop.zone, drop.index);
      else if (drop?.rect) wb.detachTab(tab.id, drop.rect);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    window.addEventListener('blur', onEnd);
  };

  return (
    <View
      ref={box}
      // The sidebar's panes are where a floating window can be dropped (see dockTargetAt); a
      // floating window's own pane is marked for where a dragged tab can land (see tabDropAt).
      {...(float ? ({ dataSet: { wbFPane: pane.id } } as object) : ({ dataSet: { wbPane: pane.id } } as object))}
      style={styles.flex}
      onPointerDown={() => useWorkbench.getState().focus(pane.id)}
    >
      <View
        ref={strip}
        style={[styles.strip, { backgroundColor: colors.sidebar, borderBottomColor: colors.border }]}
        // A pane's strip is where a dragged tab picks its place among the tabs (see tabDropAt).
        {...({ dataSet: { wbStrip: pane.id } } as object)}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.flex}
          contentContainerStyle={styles.tabs}
          onLayout={({ nativeEvent }) => setTabWidth(Math.max(80, Math.min(200, nativeEvent.layout.width - 12)))}
        >
          {pane.tabs.map((tab) => {
            const active = tab.id === pane.active;
            const hovered = tab.id === hoveredTab;
            return (
              <Pressable
                key={tab.id}
                onPress={() => useWorkbench.getState().activate(pane.id, tab.id)}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                {...({
                  title: tab.kind === 'file' ? tabFilePath(tab) : tabTitle(tab),
                  // A middle click closes, as in browsers.
                  onAuxClick: (e: MouseEvent) => {
                    if (e.button === 1) closeTab(tab);
                  },
                  onContextMenu: (e: MouseEvent) => {
                    e.preventDefault();
                    setTabMenu({ anchor: { x: e.clientX, y: e.clientY }, tab, spot: spot() });
                  },
                  // Dragging the tab: to another pane or window, or out as a floating window.
                  onPointerDown: (e: unknown) => startTabDrag(e, tab),
                  onPointerEnter: () => setHoveredTab(tab.id),
                  onPointerLeave: () => setHoveredTab((id) => (id === tab.id ? null : id)),
                  dataSet: { wbTab: tab.id },
                } as object)}
                style={[
                  styles.tab,
                  tab.pinned && styles.tabPinned,
                  { maxWidth: tabWidth },
                  active
                    ? [styles.tabActive, { backgroundColor: chip, borderColor: scheme === 'dark' ? 'transparent' : colors.border }]
                    : hovered && { backgroundColor: hover },
                ]}
              >
                <TabIcon tab={tab} color={active ? colors.text : colors.textSecondary} />
                <Text numberOfLines={1} style={[
                  styles.tabText,
                  { color: active ? colors.text : colors.textSecondary },
                  hovered && (tab.pinned ? styles.fadePinned : pinnable(tab) ? styles.fadeTwo : styles.fadeOne),
                ]}>
                  {tabTitle(tab)}
                </Text>
                <View style={styles.tabActions}>
                  {/* Shown while the tab is hovered, except a pinned tab's pin (a click unpins it), which always is. */}
                  {pinnable(tab) && (
                    <Pressable
                      onPress={() => setTabPinned(tab, !tab.pinned, screen)}
                      accessibilityLabel={tab.pinned ? `${unpinLabel(tab)}: ${tabTitle(tab)}` : `Pin ${tabTitle(tab)} to every chat`}
                      accessibilityRole="button"
                      hitSlop={4}
                      {...({ title: tab.pinned ? unpinLabel(tab) : 'Pin: keep this tab in every chat' } as object)}
                      style={({ hovered: over }: { hovered?: boolean }) => [
                        styles.tabClose,
                        !(tab.pinned || hovered) && styles.hidden,
                        over && { backgroundColor: colors.surfaceHover },
                      ]}
                    >
                      <MaterialCommunityIcons
                        name={tab.pinned ? 'pin' : 'pin-outline'}
                        size={13}
                        color={tab.pinned ? colors.text : colors.textSecondary}
                      />
                    </Pressable>
                  )}
                  <Pressable
                    onPress={() => closeTab(tab)}
                    accessibilityLabel={`Close ${tabTitle(tab)}`}
                    accessibilityRole="button"
                    hitSlop={4}
                    style={({ hovered: over }: { hovered?: boolean }) => [
                      styles.tabClose,
                      !hovered && styles.hidden,
                      over && { backgroundColor: colors.surfaceHover },
                    ]}
                  >
                    <Feather name="x" size={12} color={colors.textSecondary} />
                  </Pressable>
                </View>
                {/* In a split, the pane taking the keyboard shows it under its current tab. */}
                {active && many && focused && <View style={[styles.focusMark, { backgroundColor: colors.accent }]} />}
              </Pressable>
            );
          })}
        </ScrollView>
        {/* Outside the scrolling tabs, so it stays in reach however many there are. */}
        <IconButton icon="plus" label={`New tab (${modKey()}+T)`} size={14} onPress={() => useWorkbench.getState().openTab({ kind: 'new' }, pane.id)} />
        {/* A floating window's own title bar docks it; closing its last tab closes it. */}
        {!float && (
          <IconButton
            mci="dock-window"
            label="Float this pane in its own window"
            size={14}
            onPress={() => useWorkbench.getState().detachPane(pane.id, spot())}
          />
        )}
        {split && !float && <IconButton icon="x" label="Close this pane" size={14} onPress={() => closePane(pane.id)} />}
      </View>
      <View style={styles.flex}>
        {pane.tabs.length === 0 && <Launcher open={open} title="Open in this pane" />}
        {pane.tabs.map((tab) => {
          const active = tab.id === pane.active;
          const visible = shown && active;
          return (
            // Every tab of this chat's stays mounted, so terminals keep their screen and pages their state.
            <View key={tab.id} style={[StyleSheet.absoluteFill, !active && styles.hidden]}>
              {tab.kind === 'files' ? (
                <FilesTab paneId={pane.id} visible={visible} workspace={tab.workspace} />
              ) : tab.kind === 'file' ? (
                tab.deviceId ? (
                  <HostedFileTab tab={tab} visible={visible} />
                ) : (
                  <FileTab tabId={tab.id} uri={tab.uri ?? ''} visible={visible} />
                )
              ) : tab.kind === 'browser' ? (
                <BrowserTab tab={tab} visible={visible && !covered} layer={layer} />
              ) : tab.kind === 'side' ? (
                <SideChatTab visible={visible} />
              ) : tab.kind === 'agents' ? (
                <SubagentsTab tab={tab} />
              ) : tab.kind === 'board' ? (
                <BoardTab />
              ) : tab.kind === 'swarm' ? (
                <SwarmBoardTab />
              ) : tab.kind === 'workflows' ? (
                <WorkflowsTab tab={tab} />
              ) : tab.kind === 'details' ? (
                <DetailsTab visible={visible} />
              ) : tab.kind === 'new' ? (
                <Launcher open={open} title="Open in this tab" />
              ) : (
                <TerminalTab tab={tab} visible={visible} />
              )}
            </View>
          );
        })}
      </View>
      <ContextMenu
        anchor={tabMenu?.anchor ?? null}
        items={tabMenu ? tabMenuItems(tabMenu.tab, screen, { float: !!float, alone: pane.tabs.length === 1, spot: tabMenu.spot }) : []}
        onClose={() => setTabMenu(null)}
      />
    </View>
  );
}

const pinnable = (tab: WorkbenchTab) => tab.kind !== 'new';

/**
 * A tab's right-click menu. `screen`: the workspace on screen (see setPinned). `where`: whether its
 * pane floats, whether it's alone there, and where a window taken out of it opens.
 */
function tabMenuItems(tab: WorkbenchTab, screen: string | null, where: { float: boolean; alone: boolean; spot: FloatRect }): MenuItem[] {
  const items: MenuItem[] = [];
  const wb = useWorkbench.getState();
  if (where.float) items.push({ label: 'Move to the sidebar', icon: { mci: 'dock-right' }, onPress: () => wb.dockTab(tab.id) });
  if (!(where.float && where.alone)) {
    items.push({ label: 'Move to a floating window', icon: { mci: 'dock-window' }, onPress: () => wb.detachTab(tab.id, where.spot) });
  }
  if (pinnable(tab)) {
    const pin = (on: boolean) => () => setTabPinned(tab, on, screen);
    items.push(
      tab.pinned
        ? { label: unpinLabel(tab), icon: { mci: 'pin-off-outline' }, onPress: pin(false) }
        : { label: tab.kind === 'files' && (tab.workspace || screen) ? 'Pin these files to every chat' : 'Pin tab to every chat', icon: { mci: 'pin-outline' }, onPress: pin(true) }
    );
  }
  items.push({ label: tab.pinned ? 'Close tab in every chat' : 'Close tab', icon: { feather: 'x' }, onPress: () => closeTab(tab) });
  return items;
}

/** An empty pane or tab: what it can show, each a click away, with the keys that open it from anywhere. */
function Launcher({ open, title }: { open: Record<'files' | 'side' | 'agents' | 'board' | 'swarm' | 'workflows' | 'details' | 'browser' | 'terminal', () => void>; title: string }) {
  const { colors } = useTheme();
  const rows = [
    { key: 'files', icon: 'folder', label: 'Files', detail: 'The folder of what’s on screen' },
    { key: 'side', icon: 'message-circle', label: 'Side chat', detail: 'Ask about this chat without adding to it' },
    { key: 'agents', icon: 'git-branch', label: 'Subagents', detail: 'Watch the work this chat delegated' },
    { key: 'board', icon: 'trello', label: 'Kanban', detail: 'Tasks to line up and hand to agents' },
    { key: 'swarm', icon: 'users', label: 'Swarm board', detail: 'Teams, tasks and shared board of /megaswarm' },
    { key: 'workflows', icon: 'sitemap', label: 'Workflows', detail: 'Saved multi-step tasks and their runs' },
    { key: 'details', icon: 'bar-chart-2', label: 'Details', detail: 'This chat’s context, cache and time' },
    { key: 'browser', icon: 'globe', label: 'Browser', detail: 'Any site, signed in as you', keys: `${modKey()}+B` },
    { key: 'terminal', icon: 'terminal', label: 'Terminal', detail: 'Starts in that folder', keys: `${modKey()}+\`` },
  ] as const;
  return (
    <View style={styles.launcher}>
      <View style={styles.launchList}>
        <Text style={[styles.launcherTitle, { color: colors.textSecondary }]}>{title}</Text>
        {rows.map((row) => (
          <Pressable
            key={row.key}
            onPress={open[row.key]}
            accessibilityRole="button"
            style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [
              styles.launchRow,
              (hovered || pressed) && { backgroundColor: colors.surfaceHover },
            ]}
          >
            <View style={[styles.launchIcon, { backgroundColor: colors.surface }]}>
              <LineIcon name={row.icon} size={15} color={colors.text} />
            </View>
            <View style={styles.launchTexts}>
              <Text style={[styles.launchLabel, { color: colors.text }]}>{row.label}</Text>
              <Text numberOfLines={1} style={[styles.launchDetail, { color: colors.textTertiary }]}>
                {row.detail}
              </Text>
            </View>
            {'keys' in row && (
              <Text style={[styles.keys, { color: colors.textTertiary, borderColor: colors.border }]}>{row.keys}</Text>
            )}
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const FLOAT_MIN_W = 300;
const FLOAT_MIN_H = 200;
const FLOAT_BAR = 30;
/** How much of a window's title bar stays in the window however far it's dragged. */
const FLOAT_KEEP = 90;

/**
 * Where a window taken out of a pane opens: about the pane's size, over the chat beside the
 * sidebar, each one more a step down and along so they don't hide each other.
 */
function floatSpot(from: HTMLElement | null): FloatRect {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const r = from?.getBoundingClientRect();
  const w = clamp(r?.width ?? 480, Math.min(FLOAT_MIN_W, W), Math.min(620, W - 32));
  const h = clamp((r?.height ?? 420) + FLOAT_BAR, Math.min(FLOAT_MIN_H, H), Math.min(560, H - 32));
  const step = 28 * (useWorkbench.getState().floats.length % 6);
  return { x: clamp((r?.left ?? W) - w - 24 + step, 16, Math.max(16, W - w - 16)), y: clamp((r?.top ?? 60) + 24 + step, 16, Math.max(16, H - h - 16)), w, h };
}

/** A window's place kept in the app's window as it is now: at least its minimum size, its title bar in reach. */
function fitFloat({ x, y, w, h }: FloatRect, W: number, H: number): FloatRect {
  const fw = clamp(w, Math.min(FLOAT_MIN_W, W), Math.max(FLOAT_MIN_W, W));
  const fh = clamp(h, Math.min(FLOAT_MIN_H, H), Math.max(FLOAT_MIN_H, H));
  return { x: clamp(x, FLOAT_KEEP - fw, W - FLOAT_KEEP), y: clamp(y, 0, H - FLOAT_BAR), w: fw, h: fh };
}

/** Follows the pointer from `down` until it's let go, with `cursor` all the way. */
function trackPointer(down: PointerEvent, cursor: string, move: (dx: number, dy: number) => void, end: () => void) {
  const body = document.body.style;
  const before = { cursor: body.cursor, userSelect: body.userSelect };
  body.cursor = cursor;
  body.userSelect = 'none';
  // Iframes would swallow the pointer as it crosses them.
  const shield = document.createElement('div');
  Object.assign(shield.style, { position: 'fixed', inset: '0', zIndex: '9999', cursor });
  document.body.appendChild(shield);
  // The pointer reports far more often than the screen paints, and each move re-lays the page
  // out to answer where a drop would land: keep only the latest delta and move once a frame.
  let at: { dx: number; dy: number } | null = null;
  let frame = 0;
  let done = false;
  const paint = () => {
    frame = 0;
    if (done) return;
    const { dx, dy } = at!;
    at = null;
    move(dx, dy);
  };
  const onMove = (m: PointerEvent) => {
    at = { dx: m.clientX - down.clientX, dy: m.clientY - down.clientY };
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const onEnd = () => {
    done = true;
    cancelAnimationFrame(frame);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onEnd);
    window.removeEventListener('pointercancel', onEnd);
    shield.remove();
    body.cursor = before.cursor;
    body.userSelect = before.userSelect;
    end();
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onEnd);
  window.addEventListener('pointercancel', onEnd);
}

/**
 * The panes taken out of the sidebar, each in a window floating over the app: drag its title bar
 * to move it, its edges to resize it, or its button to dock it back in the sidebar. It closes with
 * its last tab. They
 * belong to the chat on screen, like the sidebar's, and show whether the sidebar is open or not.
 * DesktopShell mounts them over the whole window.
 */
// Memoized: DesktopShell re-renders with every frame of a sidebar drag, and these don't depend on it.
export const WorkbenchFloats = memo(function WorkbenchFloats() {
  const path = usePathname();
  const besideChat = useBesideChat(path);
  const floats = useWorkbench((s) => s.floats);
  const board = useWorkbench((s) => s.key);
  // Out of the way of a page shown as a dialog, which they'd otherwise cover.
  const shown = besideChat && !isDialogPath(path);
  const dragging = useTabDrag((s) => s.tab);
  // The previews of a dragged tab draw in here too, so this shows while a tab flies even without windows.
  if (!floats.length && !dragging) return null;
  return (
    <View
      pointerEvents="box-none"
      {...({ inert: shown ? undefined : true } as object)}
      aria-hidden={!shown}
      style={[StyleSheet.absoluteFill, styles.floats, !shown && styles.hidden]}
    >
      {floats.map((f, i) => (
        // Built afresh for each chat's, as the sidebar's panes are.
        <FloatWindow key={`${board}:${f.id}`} float={f} layer={i} shown={shown} />
      ))}
      <TabDragLayer />
    </View>
  );
});

/** How near a pane's edge, as a share of its size, a dropped window splits it rather than joining it. */
const DOCK_EDGE = 0.28;
/** How near the window's right edge a window dragged docks with the sidebar folded away. */
const DOCK_RIGHT = 56;

/** Where a floating window let go would dock, and the room it would take there. Without `pane`, as the dock button docks it. */
type DockTarget = { pane?: string; zone: DockZone; rect: FloatRect };

/**
 * Where a floating window dragged with the pointer at (px, py) would dock: over a pane of the open
 * sidebar, beside it on the side the pointer is near, or joining it in the middle; with the sidebar
 * folded, at the window's right edge, opening it. Null anywhere else.
 */
function dockTargetAt(px: number, py: number): DockTarget | null {
  const wb = useWorkbench.getState();
  const W = window.innerWidth;
  const H = window.innerHeight;
  if (!wb.open) {
    if (px < W - DOCK_RIGHT) return null;
    const w = clamp(wb.width ?? WORKBENCH_WIDTH, Math.min(WORKBENCH_MIN, W / 2), W / 2);
    return { zone: 'center', rect: { x: W - w, y: 0, w, h: H } };
  }
  const side = document.querySelector('[data-wb-sidebar]')?.getBoundingClientRect();
  if (!side || px < side.left || px > side.right || py < side.top || py > side.bottom) return null;
  // The pane under the pointer, or over the sidebar's header, the nearest.
  const distance = (r: DOMRect) => Math.hypot(Math.max(r.left - px, 0, px - r.right), Math.max(r.top - py, 0, py - r.bottom));
  const panes = [...document.querySelectorAll<HTMLElement>('[data-wb-pane]')]
    .map((el) => ({ id: el.dataset.wbPane ?? '', r: el.getBoundingClientRect() }))
    .filter((p) => p.id && p.r.width > 0 && p.r.height > 0)
    .sort((a, b) => distance(a.r) - distance(b.r));
  const near = panes[0];
  if (!near) return null;
  const { r } = near;
  const whole = { x: r.left, y: r.top, w: r.width, h: r.height };
  // An empty sidebar is filled whole.
  if (wb.root.type === 'pane' && wb.root.tabs.length === 0) return { pane: near.id, zone: 'center', rect: whole };
  const fx = clamp((px - r.left) / r.width, 0, 1);
  const fy = clamp((py - r.top) / r.height, 0, 1);
  const [zone, d] = (
    [
      ['left', fx],
      ['right', 1 - fx],
      ['top', fy],
      ['bottom', 1 - fy],
    ] as const
  ).reduce((a, b) => (b[1] < a[1] ? b : a));
  if (d > DOCK_EDGE) return { pane: near.id, zone: 'center', rect: whole };
  const half = {
    left: { ...whole, w: r.width / 2 },
    right: { ...whole, x: r.left + r.width / 2, w: r.width / 2 },
    top: { ...whole, h: r.height / 2 },
    bottom: { ...whole, y: r.top + r.height / 2, h: r.height / 2 },
  }[zone];
  return { pane: near.id, zone, rect: half };
}

const sameTarget = (a: DockTarget | null, b: DockTarget | null) =>
  a === b ||
  (!!a && !!b && a.pane === b.pane && a.zone === b.zone && a.rect.x === b.rect.x && a.rect.y === b.rect.y && a.rect.w === b.rect.w && a.rect.h === b.rect.h);

/** Where a window dragged would dock if let go: the room it would take, tinted. */
function DockPreview({ rect }: { rect: FloatRect }) {
  const { colors } = useTheme();
  return (
    <View
      pointerEvents="none"
      // Counted as a floating window, the topmost, so the browsers under it step aside.
      {...({ dataSet: { wbFloat: '9999' } } as object)}
      style={[
        styles.preview,
        { left: rect.x + 4, top: rect.y + 4, width: Math.max(0, rect.w - 8), height: Math.max(0, rect.h - 8), borderColor: colors.accent },
      ]}
    >
      <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.accent, opacity: 0.16 }]} />
    </View>
  );
}

type Edges = { l?: boolean; t?: boolean; r?: boolean; b?: boolean };
const EDGES: { edges: Edges; style: ViewStyle; cursor: string }[] = [
  { edges: { l: true }, style: { left: -3, top: 8, bottom: 8, width: 6 }, cursor: 'ew-resize' },
  { edges: { r: true }, style: { right: -3, top: 8, bottom: 8, width: 6 }, cursor: 'ew-resize' },
  { edges: { t: true }, style: { top: -3, left: 8, right: 8, height: 6 }, cursor: 'ns-resize' },
  { edges: { b: true }, style: { bottom: -3, left: 8, right: 8, height: 6 }, cursor: 'ns-resize' },
  { edges: { l: true, t: true }, style: { left: -3, top: -3, width: 12, height: 12 }, cursor: 'nwse-resize' },
  { edges: { r: true, t: true }, style: { right: -3, top: -3, width: 12, height: 12 }, cursor: 'nesw-resize' },
  { edges: { l: true, b: true }, style: { left: -3, bottom: -3, width: 12, height: 12 }, cursor: 'nesw-resize' },
  { edges: { r: true, b: true }, style: { right: -3, bottom: -3, width: 12, height: 12 }, cursor: 'nwse-resize' },
];

function FloatWindow({ float, layer, shown }: { float: FloatPane; layer: number; shown: boolean }) {
  const { colors } = useTheme();
  const { width: W, height: H } = useWindowDimensions();
  // Where it's being dragged to; saved once let go.
  const [live, setLive] = useState<FloatRect | null>(null);
  // Where it would dock if let go now, while its title bar is dragged over the sidebar.
  const [target, setTarget] = useState<DockTarget | null>(null);
  const rect = fitFloat(live ?? float, W, H);
  const focused = useWorkbench((s) => s.focused === float.pane.id);
  const active = float.pane.tabs.find((t) => t.id === float.pane.active) ?? float.pane.tabs[0];
  // The same element while it moves, so a drag doesn't re-render its tabs.
  const content = useMemo(() => <Pane pane={float.pane} shown={shown} float={float.id} layer={layer} />, [float.pane, float.id, shown, layer]);

  /** With `docks`, the window can be let go over the sidebar to dock there (a move, not a resize). */
  const drag = (e: { nativeEvent: unknown }, cursor: string, place: (start: FloatRect, dx: number, dy: number) => FloatRect, docks = false) => {
    const down = e.nativeEvent as PointerEvent;
    if (down.button !== 0) return;
    down.preventDefault();
    useWorkbench.getState().focus(float.pane.id);
    const start = rect;
    let latest = start;
    let dock: DockTarget | null = null;
    trackPointer(
      down,
      cursor,
      (dx, dy) => {
        latest = fitFloat(place(start, dx, dy), window.innerWidth, window.innerHeight);
        setLive(latest);
        if (docks) {
          const next = dockTargetAt(down.clientX + dx, down.clientY + dy);
          if (!sameTarget(next, dock)) setTarget((dock = next));
        }
      },
      () => {
        const wb = useWorkbench.getState();
        if (dock?.pane) wb.dockFloatAt(float.id, dock.pane, dock.zone);
        else if (dock) wb.dockFloat(float.id);
        else if (latest !== start) wb.placeFloat(float.id, latest, true);
        setLive(null);
        setTarget(null);
      }
    );
  };

  const onBarDown = (e: { nativeEvent: unknown }) => {
    // Its buttons are pressed, not dragged.
    if ((e.nativeEvent as PointerEvent).target instanceof Element && ((e.nativeEvent as PointerEvent).target as Element).closest('[role="button"]')) return;
    drag(e, 'grabbing', (s, dx, dy) => ({ ...s, x: s.x + dx, y: s.y + dy }), true);
  };

  const resize = (edges: Edges, cursor: string) => (e: { nativeEvent: unknown }) =>
    drag(e, cursor, (s, dx, dy) => {
      let { x, y, w, h } = s;
      if (edges.r) w = Math.max(FLOAT_MIN_W, s.w + dx);
      if (edges.b) h = Math.max(FLOAT_MIN_H, s.h + dy);
      if (edges.l) {
        w = Math.max(FLOAT_MIN_W, s.w - dx);
        x = s.x + s.w - w;
      }
      if (edges.t) {
        h = Math.max(FLOAT_MIN_H, s.h - dy);
        y = s.y + s.h - h;
      }
      return { x, y, w, h };
    });

  return (
    <>
      {target && <DockPreview rect={target.rect} />}
      <View
        role="dialog"
        aria-label={active ? `Floating window: ${tabTitle(active)}` : 'Floating window'}
        {...({ dataSet: { wbFloat: String(layer) } } as object)}
        onPointerDown={() => useWorkbench.getState().focus(float.pane.id)}
        style={[
          styles.float,
          {
            left: rect.x,
            top: rect.y,
            width: rect.w,
            height: rect.h,
            backgroundColor: colors.background,
            borderColor: focused ? colors.popoverBorder : colors.border,
          },
          // See-through over where it would dock, so the preview shows.
          target && styles.floatDocking,
        ]}
      >
        <View
          onPointerDown={onBarDown}
          {...({ title: 'Drag to move' } as object)}
          style={[styles.floatBar, { backgroundColor: colors.sidebar, borderBottomColor: colors.border, cursor: 'grab' } as ViewStyle]}
        >
          {active && <TabIcon tab={active} color={colors.textSecondary} />}
          <Text numberOfLines={1} style={[styles.floatTitle, { color: focused ? colors.text : colors.textSecondary }]}>
            {active ? tabTitle(active) : 'Empty pane'}
          </Text>
          <IconButton mci="dock-right" label="Dock in the sidebar" size={14} onPress={() => useWorkbench.getState().dockFloat(float.id)} />
        </View>
        <View style={styles.flex}>{content}</View>
        {EDGES.map(({ edges, style, cursor }) => (
          <View key={cursor + Object.keys(edges).join('')} onPointerDown={resize(edges, cursor)} style={[styles.floatEdge, style, { cursor } as ViewStyle]} />
        ))}
      </View>
    </>
  );
}

/** The sidebar's left edge: drag to widen it, double-click for the default width. */
function EdgeHandle({ width, max, onDragging }: { width: number; max: number; onDragging: (on: boolean) => void }) {
  const { colors } = useTheme();
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const lastDown = useRef(0);

  const onPointerDown = (e: { nativeEvent: unknown }) => {
    const down = e.nativeEvent as PointerEvent;
    if (down.button !== 0) return;
    down.preventDefault();
    const setWidth = useWorkbench.getState().setWidth;
    if (down.timeStamp - lastDown.current < 350) {
      lastDown.current = 0;
      setWidth(null, true);
      return;
    }
    lastDown.current = down.timeStamp;
    const startX = down.clientX;
    let latest = width;
    setDragging(true);
    onDragging(true);
    const body = document.body.style;
    const before = { cursor: body.cursor, userSelect: body.userSelect };
    body.cursor = 'col-resize';
    body.userSelect = 'none';
    const shield = document.createElement('div');
    Object.assign(shield.style, { position: 'fixed', inset: '0', zIndex: '9999', cursor: 'col-resize' });
    document.body.appendChild(shield);
    // Pointer events can come far faster than the screen draws: apply at most one width per frame.
    let frame = 0;
    const move = (m: PointerEvent) => {
      latest = clamp(width - (m.clientX - startX), WORKBENCH_MIN, Math.max(WORKBENCH_MIN, max));
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        setWidth(latest);
      });
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      cancelAnimationFrame(frame);
      shield.remove();
      body.cursor = before.cursor;
      body.userSelect = before.userSelect;
      setDragging(false);
      onDragging(false);
      setWidth(latest, true);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  return (
    <View
      accessibilityLabel="Resize the workbench"
      {...({ title: 'Drag to resize. Double-click to reset.' } as object)}
      onPointerDown={onPointerDown}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={[styles.edge, { cursor: 'col-resize' } as unknown as ViewStyle]}
    >
      <View style={[styles.edgeLine, (hovered || dragging) && { backgroundColor: colors.accent }]} />
    </View>
  );
}

/** The button that shows and hides the workbench, for the top bars of chats and projects. */
export function WorkbenchToggle() {
  const wide = useWideLayout();
  const { colors } = useTheme();
  const open = useWorkbench((s) => s.open);
  if (!wide) return <CompactToggle />;
  if (!isDesktop()) return null;
  const label = `${open ? 'Hide' : 'Show'} workbench (${modKey()}+Alt+B)`;
  return (
    <Pressable
      onPress={() => useWorkbench.getState().toggle()}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }}
      {...({ title: label } as object)}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        styles.toggle,
        (open || pressed || hovered) && { backgroundColor: colors.surfaceHover },
      ]}
    >
      {/* The sidebar icon, turned to put its bar on the right. */}
      <View style={styles.mirrored}>
        <Feather name="sidebar" size={19} color={open ? colors.text : colors.textSecondary} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0, minHeight: 0 },
  slot: { zIndex: 1 },
  dim: { zIndex: 20 },
  clip: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, overflow: 'hidden' },
  panel: { position: 'absolute', top: 0, bottom: 0, left: 0, borderLeftWidth: StyleSheet.hairlineWidth },
  edge: { position: 'absolute', top: 0, bottom: 0, left: -4, width: 8, zIndex: 10, alignItems: 'center' },
  edgeLine: { width: 2, height: '100%' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 52, paddingLeft: 12, paddingRight: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  badge: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  headerTexts: { flex: 1, minWidth: 0, marginLeft: 4, marginRight: 4 },
  headerTitle: { fontSize: 13, fontWeight: '600', lineHeight: 17 },
  headerSub: { fontSize: 11.5, lineHeight: 15 },
  group: { flexDirection: 'row', alignItems: 'center', gap: 1 },
  divider: { width: StyleSheet.hairlineWidth, height: 16, marginHorizontal: 3 },
  strip: { flexDirection: 'row', alignItems: 'center', gap: 1, height: 36, paddingRight: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  tabs: { alignItems: 'center', gap: 2, height: 36, paddingHorizontal: 6 },
  tab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    height: 28,
    paddingHorizontal: 9,
    borderRadius: 7,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
  },
  // Room for the pin it always shows.
  tabPinned: { paddingRight: 21 },
  tabActive: { shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 2, shadowOffset: { width: 0, height: 1 } },
  tabText: { fontSize: 12.5, fontWeight: '500', minWidth: 0, marginHorizontal: 2, flexShrink: 1, flexGrow: 1 },
  // Laid over the end of the title, which fades out beneath them: hovering never changes a tab's width.
  tabActions: { position: 'absolute', right: 2, top: 4, flexDirection: 'row' },
  fadeOne: { maskImage: 'linear-gradient(to right, black calc(100% - 19px), transparent calc(100% - 7px))' } as ViewStyle,
  fadeTwo: { maskImage: 'linear-gradient(to right, black calc(100% - 35px), transparent calc(100% - 23px))' } as ViewStyle,
  fadePinned: { maskImage: 'linear-gradient(to right, black calc(100% - 23px), transparent calc(100% - 11px))' } as ViewStyle,
  tabClose: { width: 16, height: 18, borderRadius: 5, alignItems: 'center', justifyContent: 'center' },
  focusMark: { position: 'absolute', left: 9, right: 9, bottom: -1, height: 2, borderRadius: 1 },
  dividerV: { width: 1, zIndex: 5 },
  dividerH: { height: 1, zIndex: 5 },
  grabV: { position: 'absolute', top: 0, bottom: 0, left: -4, width: 9 },
  grabH: { position: 'absolute', left: 0, right: 0, top: -4, height: 9 },
  hidden: { display: 'none' },
  launcher: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
  launcherTitle: { fontSize: 13, fontWeight: '500', paddingHorizontal: 10, marginBottom: 8 },
  launchList: { width: '100%', maxWidth: 300, gap: 2 },
  launchRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10 },
  launchIcon: { width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  launchTexts: { flex: 1, minWidth: 0 },
  launchLabel: { fontSize: 13.5, fontWeight: '500' },
  launchDetail: { fontSize: 12, marginTop: 1 },
  keys: { fontSize: 11, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, borderWidth: 1, fontVariant: ['tabular-nums'] },
  toggle: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  // Over the screens and the sidebar, under the dimming of a page shown as a dialog.
  floats: { zIndex: 15 },
  float: {
    position: 'absolute',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 6 },
  },
  floatBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: FLOAT_BAR,
    paddingLeft: 10,
    paddingRight: 3,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  floatTitle: { flex: 1, minWidth: 0, fontSize: 12, fontWeight: '500' },
  floatEdge: { position: 'absolute', zIndex: 10 },
  floatDocking: { opacity: 0.55 },
  preview: { position: 'absolute', borderWidth: 2, borderRadius: 8, overflow: 'hidden' },
  dropCaret: { position: 'absolute', width: 4, borderRadius: 2, zIndex: 30 },
  dragChip: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: 240,
    height: 26,
    paddingLeft: 9,
    paddingRight: 9,
    borderRadius: 7,
    borderWidth: StyleSheet.hairlineWidth,
    zIndex: 30,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
  },
  dragChipText: { fontSize: 12.5, flexShrink: 1 },
  mirrored: { transform: [{ scaleX: -1 }] },
  rotated: { transform: [{ rotate: '90deg' }] },
});
