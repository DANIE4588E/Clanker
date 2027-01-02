import Feather from '@expo/vector-icons/Feather';
import { router, usePathname } from 'expo-router';
import { useEffect, useMemo, type ReactNode } from 'react';
import { BackHandler, Keyboard, Platform, Pressable, StyleSheet, useWindowDimensions } from 'react-native';
import { Drawer } from 'react-native-drawer-layout';
import { useWideLayout } from '@/lib/layout';
import { sectionAt, type TabId } from '@/lib/sections';
import { useTheme } from '@/lib/theme';
import { useNav } from '@/store/nav';
import { useUI } from '@/store/ui';
import { useWorkbench } from '@/store/workbench';
import { blurredDrawers } from './DrawerBackdrop';
import { MenuBars } from './SectionIcon';
import { Sidebar } from './Sidebar';

/** Where a swipe opens it too. The other tabs have things of their own that move sideways. */
const SWIPED = ['/', '/more', '/agent', '/projects'];

export function openSidebar() {
  Keyboard.dismiss();
  useUI.getState().setDrawerOpen(true);
}

/**
 * A phone's sidebar: a drawer on the left of every screen, that the chat and the tab pages open. A
 * desktop window has it in its section panel (DesktopShell) instead, so there this stays shut and empty.
 */
export function SidebarDrawer({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const wide = useWideLayout();
  const path = usePathname();
  const section = sectionAt(path);
  const isTab = useNav((s) => !!section && s.tabs.includes(section));
  const here = !wide && isTab;
  const open = useUI((s) => s.drawerOpen) && here;
  // The effort slider swipes across the same edge, so pause the drawer gesture while it is open.
  const effortOpen = useUI((s) => s.effortOpen);
  // So is a web preview being touched, which takes drags for itself,
  const webTouch = useUI((s) => s.webTouch);
  // and so is a finger on a sideways scroller, whose swipe should scroll, not open.
  const hScrollTouch = useUI((s) => s.hScrollTouch);
  // The workbench drawer is open on the other side: a swipe there is for closing it.
  const workbenchOpen = useWorkbench((s) => s.open) && path === '/';

  // Going to a page without it shuts it for good, rather than until the way back.
  useEffect(() => {
    if (!here) useUI.getState().setDrawerOpen(false);
  }, [here]);

  useEffect(() => {
    if (!open) return;
    const close = () => {
      useUI.getState().setDrawerOpen(false);
      return true;
    };
    if (Platform.OS === 'web') {
      const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
      window.addEventListener('keydown', onKey);
      return () => window.removeEventListener('keydown', onKey);
    }
    const back = BackHandler.addEventListener('hardwareBackPress', close);
    return () => back.remove();
  }, [open]);

  // One element, so opening and shutting it doesn't draw the chat list again.
  const sidebar = useMemo(() => (wide ? null : <Sidebar />), [wide]);
  return (
    <Drawer
      open={open}
      onOpen={() => useUI.getState().setDrawerOpen(true)}
      onClose={() => useUI.getState().setDrawerOpen(false)}
      drawerPosition="left"
      drawerType={wide || blurredDrawers ? 'front' : 'slide'}
      swipeEnabled={here && (open || SWIPED.includes(path)) && !workbenchOpen && !effortOpen && !webTouch && !hScrollTouch}
      swipeEdgeWidth={width / 2}
      drawerStyle={{ width: blurredDrawers ? width : Math.min(width * 0.85, 360), backgroundColor: blurredDrawers ? 'transparent' : colors.sidebar, ...(wide ? { display: 'none' } : null) }}
      overlayStyle={{ backgroundColor: blurredDrawers ? 'transparent' : colors.overlay }}
      overlayAccessibilityLabel="Close sidebar"
      renderDrawerContent={() => sidebar}
    >
      {children}
    </Drawer>
  );
}

/** The header button that opens it, on a tab page: there's no page before it to go back to. */
export function SidebarHeaderButton({ id }: { id: TabId }) {
  const { colors } = useTheme();
  // Unpinned while it's open, it's a page to go back from.
  const isTab = useNav((s) => s.tabs.includes(id));
  return (
    <Pressable
      onPress={isTab ? openSidebar : () => router.back()}
      accessibilityRole="button"
      accessibilityLabel={isTab ? 'Open sidebar' : 'Back'}
      hitSlop={6}
      style={({ pressed }) => [styles.button, pressed && { opacity: 0.5 }]}
    >
      {isTab ? <MenuBars color={colors.text} /> : <Feather name="arrow-left" size={24} color={colors.text} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', ...(Platform.OS === 'web' ? { marginLeft: 8 } : null) },
});
