import { CompactWorkbench, WorkbenchDrawer } from './workbench/CompactWorkbench';
import Feather from '@expo/vector-icons/Feather';
import { router, usePathname, type Href } from 'expo-router';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type ViewStyle } from 'react-native';
import { LineIcon, type LineIconName } from '@/components/LineIcon';
import { PluginTile } from '@/components/PluginIcon';
import { ClankerMark } from '@/components/ClankerMark';
import { Sidebar } from '@/components/Sidebar';
import { SidebarDrawer } from '@/components/SidebarDrawer';
import { Workbench, WorkbenchFloats } from '@/components/desktop/workbench';
import { PLUGINS } from '@/lib/plugins/catalog';
import { isDialogPath, MAIN_MIN, useOpenSection, PANEL_MAX, PANEL_MIN, PANEL_WIDTH, useWideLayout } from '@/lib/layout';
import { useTheme } from '@/lib/theme';
import { updatesSupported } from '@/lib/updates';
import { usePlugins } from '@/store/plugins';
import { useUI } from '@/store/ui';
import { desktopConfig, isDesktop } from '@/platform/desktop';

type Icon = keyof typeof Feather.glyphMap;
type Section = 'chats' | 'library' | 'customize' | 'settings';

/** Which section a route belongs to, for sidebar navigation. */
function sectionOf(path: string): Section {
  if (path.startsWith('/library') || path.startsWith('/chats/files')) return 'library';
  if (path.startsWith('/plugins') || path.startsWith('/skills')) return 'customize';
  if (path.startsWith('/settings') || path.startsWith('/usage') || path.startsWith('/pair')) return 'settings';
  return 'chats';
}

export function DesktopShell({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  const wide = useWideLayout();
  const path = usePathname();
  const section = sectionOf(path);
  const collapsed = useUI((s) => s.sidebarCollapsed);
  const mod = desktopConfig()?.os === 'macos' ? 'Cmd' : 'Ctrl';
  // Chats have their own header button. Other pages need room beside the navigation header.
  const outsideToggle = collapsed && path !== '/' && path !== '/projects/chat';
  const dragged = useUI((s) => s.sidebarWidth);
  const { width: windowWidth } = useWindowDimensions();
  // As wide as it was dragged, but never so wide that the chat beside it gets cramped.
  const maxPanel = Math.max(PANEL_MIN, Math.min(PANEL_MAX, windowWidth - MAIN_MIN));
  const panelWidth = clamp(dragged ?? PANEL_WIDTH, PANEL_MIN, maxPanel);
  const sidebarWidth = collapsed ? (outsideToggle ? 52 : 0) : panelWidth;
  // The same element while only the width changes, so a drag doesn't re-render the chat list.
  const panel = useMemo(
    () =>
      section === 'chats' ? (
        <Sidebar desktop />
      ) : section === 'library' ? (
        <LibraryPanel path={path} />
      ) : section === 'customize' ? (
        <CustomizePanel path={path} />
      ) : (
        <SettingsPanel path={path} />
      ),
    [section, path]
  );

  // The panel slides shut rather than vanishing, so its contents stay until the slide has played.
  const [closing, setClosing] = useState(false);
  const [prevCollapsed, setPrevCollapsed] = useState(collapsed);
  if (prevCollapsed !== collapsed) {
    setPrevCollapsed(collapsed);
    setClosing(collapsed && !reduceMotion());
  }
  useEffect(() => {
    if (!closing) return;
    const t = setTimeout(() => setClosing(false), SLIDE_MS);
    return () => clearTimeout(t);
  }, [closing]);
  // A drag of the edge follows the pointer directly, without easing behind it.
  const [resizing, setResizing] = useState(false);
  const slide = !resizing && !reduceMotion();

  // Ctrl+Shift+S (Cmd+Shift+S on macOS) folds the panel away and back, as in other desktop chat apps.
  useEffect(() => {
    if (!wide || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        useUI.getState().toggleSidebar();
      }
    };
    // Captured on the way down: react-native-web's text inputs stop keydown from bubbling past them.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [wide]);

  return (
    <View style={[styles.shell, { backgroundColor: colors.sidebar }]}>
      {wide && outsideToggle && (
        <View style={{ width: 52, padding: 6, paddingTop: 8, backgroundColor: colors.background }}>
          <SidebarButton icon="sidebar" label={`Expand sidebar (${mod}+Shift+S)`} onPress={useUI.getState().toggleSidebar} />
        </View>
      )}
      {wide && (
        <View
          // Hidden from the keyboard and screen readers while shut.
          {...({ inert: collapsed ? true : undefined } as object)}
          aria-hidden={collapsed}
          style={[
            styles.panelSlot,
            { width: collapsed ? 0 : panelWidth },
            slide && ({ transitionProperty: 'width', transitionDuration: `${SLIDE_MS}ms`, transitionTimingFunction: SLIDE_EASE } as unknown as ViewStyle),
          ]}
        >
          {/* Keeps its full width while the slot narrows, so it slides out of view
              instead of squeezing its rows as it goes. */}
          <View style={styles.panelClip}>
            <View style={[styles.panel, { width: panelWidth, backgroundColor: colors.sidebar, borderRightColor: colors.border }]}>
              {(!collapsed || closing) && panel}
            </View>
          </View>
          {!collapsed && <ResizeHandle width={panelWidth} max={maxPanel} onDragging={setResizing} />}
        </View>
      )}
      {Platform.OS === 'web' ? (
        <View style={[styles.main, { backgroundColor: colors.background }]}>
          <SidebarDrawer>{children}</SidebarDrawer>
        </View>
      ) : (
        // A phone's workbench slides in from the right, as the sidebar does from the left.
        <WorkbenchDrawer>
          <View style={[styles.main, { backgroundColor: colors.background }]}>
            <SidebarDrawer>{children}</SidebarDrawer>
          </View>
        </WorkbenchDrawer>
      )}
      {/* A narrow web window's workbench, over the screens. */}
      {!wide && Platform.OS === 'web' && <CompactWorkbench />}
      {/* Files, browsers and terminals, on the right (the desktop app only). */}
      {wide && isDesktop() && <Workbench max={windowWidth - sidebarWidth - MAIN_MIN} />}
      {/* Panes taken out of it, floating over the window. */}
      {wide && isDesktop() && <WorkbenchFloats />}
      {/* A page open as a dialog dims the screens behind it (see RouteDialog); this dims
          the panel to match, and like the rest of the dimming, closes it when clicked. */}
      {wide && isDialogPath(path) && (
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
          accessibilityLabel="Close"
          style={[styles.dim, { width: sidebarWidth, backgroundColor: colors.overlay }]}
        />
      )}
    </View>
  );
}

const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max);

/** How long the panel takes to slide open or shut, and its curve: quick off the mark, soft landing. */
const SLIDE_MS = 240;
const SLIDE_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';
/** Whether the system asks for less motion, in which case the panel opens and shuts at once. */
const reduceMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * The panel's right edge: drag it to make the panel wider or narrower, double-click it to put the
 * default width back. The width is kept across launches, and saved once a drag ends.
 */
function ResizeHandle({ width, max, onDragging }: { width: number; max: number; onDragging: (on: boolean) => void }) {
  const { colors } = useTheme();
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const lastDown = useRef(0);

  const onPointerDown = (e: { nativeEvent: unknown }) => {
    const down = e.nativeEvent as PointerEvent;
    if (down.button !== 0) return;
    // Keeps the drag from selecting text across the window.
    down.preventDefault();
    const setWidth = useUI.getState().setSidebarWidth;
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
    // The cursor stays the resize arrows even where the pointer runs ahead of the edge.
    body.cursor = 'col-resize';
    body.userSelect = 'none';
    // Covers the window while dragging, so the pointer passing over rows, messages and the
    // workbench doesn't set off their hover effects every frame.
    const shield = document.createElement('div');
    Object.assign(shield.style, { position: 'fixed', inset: '0', zIndex: '9999', cursor: 'col-resize' });
    document.body.appendChild(shield);
    // Pointer events can come far faster than the screen draws: apply at most one width per frame.
    let frame = 0;
    const move = (m: PointerEvent) => {
      latest = clamp(width + m.clientX - startX, PANEL_MIN, max);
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
      accessibilityLabel="Resize sidebar"
      {...({ title: 'Drag to resize. Double-click to reset.' } as object)}
      onPointerDown={onPointerDown}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={[styles.handle, { cursor: 'col-resize' } as unknown as ViewStyle]}
    >
      <View style={[styles.handleLine, (hovered || dragging) && { backgroundColor: colors.accent }]} />
    </View>
  );
}

function SidebarButton({ icon, label, onPress }: { icon: Icon; label: string; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      // Shown by the browser as a tooltip on hover.
      {...({ title: label } as object)}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        styles.sidebarButton,
        hovered && { backgroundColor: colors.surfaceHover },
        pressed && { opacity: 0.7 },
      ]}
    >
      <Feather name={icon} size={20} color={colors.textSecondary} />
    </Pressable>
  );
}

/** The title row at the top of a section panel. */
function PanelTitle({ title }: { title: string }) {
  const openSection = useOpenSection();
  const { colors } = useTheme();
  return (
    <View style={styles.panelTop}>
      <SidebarButton icon="arrow-left" label="Back to chats" onPress={() => openSection('/')} />
      <Text numberOfLines={1} style={[styles.panelTitle, { color: colors.text }]}>{title}</Text>
      <SidebarButton icon="sidebar" label="Collapse sidebar" onPress={useUI.getState().toggleSidebar} />
    </View>
  );
}

function PanelRow({ icon, label, active, onPress, leading }: { icon?: LineIconName; label: string; active?: boolean; onPress: () => void; leading?: ReactNode }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: !!active }}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        styles.row,
        (active || pressed || hovered) && { backgroundColor: colors.surfaceHover },
      ]}
    >
      {leading ?? (icon && <LineIcon name={icon} size={17} color={colors.text} />)}
      <Text numberOfLines={1} style={[styles.rowText, { color: colors.text }]}>
        {label}
      </Text>
    </Pressable>
  );
}

function PanelHeading({ title }: { title: string }) {
  const { colors } = useTheme();
  return <Text style={[styles.heading, { color: colors.textTertiary }]}>{title}</Text>;
}

function LibraryPanel({ path }: { path: string }) {
  const openSection = useOpenSection();
  return (
    <ScrollView contentContainerStyle={styles.panelContent}>
      <PanelTitle title="Library" />
      <PanelRow icon="images" label="All files" active={path === '/library'} onPress={() => openSection('/library')} />
      <PanelRow icon="paperclip" label="Uploaded in chats" active={path.startsWith('/chats/files')} onPress={() => openSection('/chats/files')} />
      <PanelRow icon="trash-2" label="Deleted" active={path.startsWith('/library/deleted')} onPress={() => openSection('/library/deleted')} />
    </ScrollView>
  );
}

function CustomizePanel({ path }: { path: string }) {
  const openSection = useOpenSection();
  const installed = usePlugins((s) => s.installed);
  const mine = useMemo(
    () => PLUGINS.filter((p) => installed[p.id]).sort((a, b) => a.title.localeCompare(b.title)),
    [installed]
  );
  const openPlugin = (id: string) => {
    openSection('/plugins');
    router.push({ pathname: '/plugins/plugin', params: { id } });
  };
  return (
    <ScrollView contentContainerStyle={styles.panelContent}>
      <PanelTitle title="Customize" />
      <PanelRow icon="plug" label="Plugins" active={path === '/plugins' || path.startsWith('/plugins/list')} onPress={() => openSection('/plugins')} />
      <PanelRow icon="book-open" label="Skills" active={path.startsWith('/skills')} onPress={() => openSection('/skills')} />
      {mine.length > 0 && <PanelHeading title="Installed" />}
      {mine.map((p) => (
        <PanelRow
          key={p.id}
          label={p.title}
          leading={<PluginTile id={p.id} size={20} />}
          onPress={() => openPlugin(p.id)}
        />
      ))}
    </ScrollView>
  );
}

const SETTINGS: { icon?: Icon; mark?: boolean; label: string; href: Href; path: string }[] = [
  { icon: 'sliders', label: 'General', href: '/settings/general', path: '/settings/general' },
  { icon: 'cloud', label: 'Providers', href: '/settings/providers', path: '/settings/providers' },
  { mark: true, label: 'Agent', href: '/settings/agent', path: '/settings/agent' },
  { icon: 'monitor', label: 'Devices', href: '/settings/devices', path: '/settings/devices' },
  { icon: 'layout', label: 'Desktop', href: '/settings/desktop', path: '/settings/desktop' },
  { icon: 'eye', label: 'Appearance', href: '/settings/appearance', path: '/settings/appearance' },
  { icon: 'bar-chart-2', label: 'Usage', href: '/usage', path: '/usage' },
];

function SettingsPanel({ path }: { path: string }) {
  const openSection = useOpenSection();
  // "Desktop" needs the app's host, which a plain browser on the dev server doesn't have.
  const base = isDesktop() ? SETTINGS : SETTINGS.filter((r) => r.path !== '/settings/desktop');
  const rows = updatesSupported
    ? [...base, { icon: 'download' as const, label: 'Updates', href: '/settings/updates' as const, path: '/settings/updates' }]
    : base;
  return (
    <ScrollView contentContainerStyle={styles.panelContent}>
      <PanelTitle title="Settings" />
      {rows.map((r) => (
        <PanelRow key={r.label} icon={r.icon} label={r.label} active={path.startsWith(r.path)} onPress={() => openSection(r.href)}
          leading={r.mark ? <ClankerMark size={17} /> : undefined} />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  shell: { flex: 1, flexDirection: 'row' },
  main: { flex: 1, overflow: 'hidden' },
  dim: { position: 'absolute', left: 0, top: 0, bottom: 0, zIndex: 20 },
  sidebarButton: { width: 40, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  panelSlot: { zIndex: 1 },
  panelClip: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, overflow: 'hidden' },
  panel: { position: 'absolute', top: 0, bottom: 0, right: 0, borderRightWidth: StyleSheet.hairlineWidth },
  // Straddles the panel's border, a little wider than it looks, so it's easy to catch.
  handle: { position: 'absolute', top: 0, bottom: 0, right: -4, width: 8, zIndex: 10, alignItems: 'center' },
  handleLine: { width: 2, height: '100%' },
  panelContent: { paddingTop: 8, paddingBottom: 16 },
  panelTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 6, paddingVertical: 8, minHeight: 52 },
  panelTitle: { flex: 1, fontSize: 16, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 8, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
  rowText: { flex: 1, fontSize: 15 },
  heading: { fontSize: 13, fontWeight: '600', paddingHorizontal: 20, paddingTop: 18, paddingBottom: 6 },
});
