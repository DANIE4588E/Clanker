import type { NotificationResponse } from 'expo-notifications';
import { useCallback, useEffect, useRef } from 'react';
import { Notifications } from '@/lib/expoNotifications';
import { workflowRunOf } from '@/lib/notifications';
import { hasTauri } from '@/platform/tauri';
import { useChats } from '@/store/chats';
import { useUI } from '@/store/ui';
import { useFlowHistory } from '@/store/workflows';
import { notify } from './Dialogs';
import { useOpenChat } from './openChat';
import { showWorkflowRun } from './WorkflowLink';

/** How long a chat that isn't here yet is given to sync: one from another device can be announced before it arrives. */
const ARRIVES_MS = 15_000;

declare global {
  /** Called by the desktop app when a system notification is clicked (desktop/app/src/notify.rs). */
  var __clankerOpenChat: ((id: string) => void) | undefined;
}

/** Opens what a tapped notification is about (see lib/notifications): its chat, or its workflow run. */
export function ReplyNotifications() {
  const openChat = useOpenChat();
  /** Ends the wait for a chat that hasn't synced yet. */
  const stopWaiting = useRef<(() => void) | undefined>(undefined);
  const openNotified = useCallback(
    (id: string) => {
      stopWaiting.current?.();
      const runId = workflowRunOf(id);
      if (runId) {
        useUI.getState().setDrawerOpen(false);
        return showWorkflowRun(runId, useFlowHistory.getState().runs[runId]?.chatId);
      }
      if (openChat(id)) return;
      const stop = () => {
        unsubscribe();
        clearTimeout(timer);
        stopWaiting.current = undefined;
      };
      const unsubscribe = useChats.subscribe((s) => {
        if (!s.conversations[id]) return;
        stop();
        openChat(id);
      });
      const timer = setTimeout(() => {
        stop();
        notify('Can’t open that chat', 'It was deleted, or hasn’t synced to this device yet.');
      }, ARRIVES_MS);
      stopWaiting.current = stop;
    },
    [openChat]
  );
  useEffect(() => () => stopWaiting.current?.(), []);
  useEffect(() => {
    if (!hasTauri()) return;
    globalThis.__clankerOpenChat = (id) => {
      if (typeof id === 'string') openNotified(id);
    };
    return () => {
      globalThis.__clankerOpenChat = undefined;
    };
  }, [openNotified]);
  useEffect(() => {
    const notifications = Notifications;
    if (!notifications) return;
    // The launch tap can arrive both ways; each notification is handled once.
    let handled = 0;
    const handle = (response: NotificationResponse | null) => {
      if (!response || response.notification.date === handled) return;
      handled = response.notification.date;
      notifications.clearLastNotificationResponse();
      const id = response.notification.request.content.data?.conversationId;
      if (typeof id === 'string') openNotified(id);
    };
    // Tapped while the app wasn't running.
    handle(notifications.getLastNotificationResponse());
    const subscription = notifications.addNotificationResponseReceivedListener(handle);
    return () => subscription.remove();
  }, [openNotified]);
  return null;
}
