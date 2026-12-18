import { useNavigation } from 'expo-router';
import { useDrawerStatus, type DrawerNavigationProp } from 'expo-router/drawer';
import { useEffect } from 'react';
import { Keyboard } from 'react-native';
import { ChatScreen } from '@/components/ChatScreen';
import { useWideLayout } from '@/lib/layout';
import { useUI } from '@/store/ui';

/** The main chat screen, in the drawer with the chat history. */
export default function MainChatScreen() {
  const navigation = useNavigation<DrawerNavigationProp<Record<string, undefined>>>();
  const status = useDrawerStatus();
  // A sidebar kept beside the chat (desktop) doesn't cover it.
  const wide = useWideLayout();
  const sidebarOpen = !wide && status === 'open';
  // The workbench drawer on the other side holds its swipe while this one is open.
  useEffect(() => useUI.getState().setDrawerOpen(sidebarOpen), [sidebarOpen]);
  return (
    <ChatScreen
      sidebarOpen={sidebarOpen}
      onMenu={
        wide
          ? undefined
          : () => {
              Keyboard.dismiss();
              navigation.openDrawer();
            }
      }
    />
  );
}
