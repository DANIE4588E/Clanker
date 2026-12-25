import { ChatScreen } from '@/components/ChatScreen';
import { openSidebar } from '@/components/SidebarDrawer';
import { useWideLayout } from '@/lib/layout';
import { useUI } from '@/store/ui';

/** The main chat screen, with the chat history in the sidebar beside it. */
export default function MainChatScreen() {
  // A sidebar kept beside the chat (desktop) doesn't cover it.
  const wide = useWideLayout();
  const open = useUI((s) => s.drawerOpen);
  return <ChatScreen sidebarOpen={!wide && open} onMenu={wide ? undefined : openSidebar} />;
}
