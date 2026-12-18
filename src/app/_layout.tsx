// First: fills in platform APIs the rest relies on (the desktop app's web build; nothing on a phone).
import '@/platform/init';
import { Slot } from 'expo-router';
import { Platform } from 'react-native';

/**
 * The computer-use overlay windows (desktop/app/src/overlay.rs) load the app at /overlay. They draw
 * only their own part, without the app around it: no desktop shell (its sidebar showed through the
 * see-through window), and none of the services the main window runs (the link to the host, resumed
 * replies, devices, the engine's modules), which a second copy would duplicate or fight over.
 */
const OVERLAY_WINDOW = Platform.OS === 'web' && typeof window !== 'undefined' && window.location.pathname.startsWith('/overlay');

// A screen opened from a link, such as a bridge's pairing code, still has the chats under it.
export const unstable_settings = OVERLAY_WINDOW ? {} : { anchor: '(drawer)' };

/* eslint-disable @typescript-eslint/no-require-imports */
const AppRoot = OVERLAY_WINDOW ? null : (require('@/components/AppRoot') as typeof import('@/components/AppRoot')).AppRoot;
/* eslint-enable @typescript-eslint/no-require-imports */

export default function RootLayout() {
  return AppRoot ? <AppRoot /> : <Slot />;
}
