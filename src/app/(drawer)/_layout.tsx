import { Drawer } from 'expo-router/drawer';
import { useWindowDimensions } from 'react-native';
import { Sidebar } from '@/components/Sidebar';
import { useWideLayout } from '@/lib/layout';
import { useTheme } from '@/lib/theme';
import { useUI } from '@/store/ui';
import { useWorkbench } from '@/store/workbench';

export default function DrawerLayout() {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  // The effort slider swipes across the same edge, so pause the drawer gesture while it is open.
  const effortOpen = useUI((s) => s.effortOpen);
  // So is a web preview being touched, which takes drags for itself,
  const webTouch = useUI((s) => s.webTouch);
  // and so is a finger on a sideways scroller, whose swipe should scroll, not open.
  const hScrollTouch = useUI((s) => s.hScrollTouch);
  // The workbench drawer is open on the other side: a swipe there is for closing it.
  const workbenchOpen = useWorkbench((s) => s.open);
  // A desktop window shows the chats in its section panel (DesktopShell) instead, so the drawer
  // stays shut and out of the way there.
  const wide = useWideLayout();

  return (
    <Drawer
      drawerContent={(props) => <Sidebar {...props} />}
      screenOptions={{
        headerShown: false,
        drawerType: wide ? 'front' : 'slide',
        swipeEnabled: !wide && !workbenchOpen && !effortOpen && !webTouch && !hScrollTouch,
        drawerStyle: {
          width: Math.min(width * 0.85, 360),
          backgroundColor: colors.sidebar,
          ...(wide ? { display: 'none' } : null),
        },
        overlayColor: colors.overlay,
        swipeEdgeWidth: width / 2,
      }}
    >
      <Drawer.Screen name="index" />
    </Drawer>
  );
}
