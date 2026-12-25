import { useCallback } from 'react';
import { Dimensions, Platform } from 'react-native';
import { useOpenSection, WIDE_MIN_WIDTH } from '@/lib/layout';
import { showOnMain } from '@/lib/sections';
import { useChats } from '@/store/chats';
import { useUI } from '@/store/ui';
import { useWorkbench } from '@/store/workbench';
import { openProjectChat } from './ProjectMenu';

/**
 * Shows a chat from anywhere, such as a notification: whatever covers it goes, be it a page, the
 * sidebar or (on a phone) the workbench. False when there's no such chat here.
 */
export function useOpenChat() {
  const openSection = useOpenSection();
  return useCallback(
    (id: string): boolean => {
      const conversation = useChats.getState().conversations[id];
      if (!conversation) return false;
      const ui = useUI.getState();
      ui.setDrawerOpen(false);
      const wide = Platform.OS === 'web' && Dimensions.get('window').width >= WIDE_MIN_WIDTH;
      if (!wide && useWorkbench.getState().key === `chat:${id}`) useWorkbench.getState().setOpen(false);
      // Open already, perhaps under other pages: back to it as it was left.
      if (ui.currentId === id) {
        openSection('/');
        return true;
      }
      openSection('/', { resetChat: true });
      // A project's chats open over its page, with a back button to it.
      if (conversation.projectId) openProjectChat(conversation.projectId, id);
      else showOnMain(id);
      return true;
    },
    [openSection]
  );
}
