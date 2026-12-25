import { Slot } from 'expo-router';

/**
 * The main chat, at the foot of the stack: other pages open over it, and closing them all leads back
 * here (see lib/layout). The sidebar that slides out beside it goes around the whole stack instead, as
 * every tab page opens it (components/SidebarDrawer).
 */
export default function ChatLayout() {
  return <Slot />;
}
