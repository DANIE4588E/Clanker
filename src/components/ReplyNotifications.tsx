import type { NotificationResponse } from 'expo-notifications';
import { router } from 'expo-router';
import { useEffect } from 'react';
import { Notifications } from '@/lib/expoNotifications';
import { hasTauri } from '@/platform/tauri';
import { useChats } from '@/store/chats';
import { useUI } from '@/store/ui';
import { workflowRunOf } from '@/lib/notifications';
import { useFlowHistory } from '@/store/workflows';
import { openProjectChat } from './ProjectMenu';
import { showWorkflowRun } from './WorkflowLink';

/** Shows the chat from on top of whatever screens are open. */
export function openChat(id: string) {
  const conversation = useChats.getState().conversations[id];
  if (!conversation || useUI.getState().currentId === id) return;
  if (router.canDismiss()) router.dismissAll();
  // A project's chats open over its page, with a back button to it.
  if (conversation.projectId) return openProjectChat(conversation.projectId, id);
  // The dismissed screens put back the main chat view as they unmount; open it after that.
  if (!useUI.getState().layers.length) return useUI.getState().open(id);
  const unsubscribe = useUI.subscribe((s) => {
    if (s.layers.length) return;
    unsubscribe();
    s.open(id);
  });
}

/** What a notification is about: a chat, or a workflow run (see notifyWorkflow). */
function openNotified(id: string) {
  const runId = workflowRunOf(id);
  if (runId) showWorkflowRun(runId, useFlowHistory.getState().runs[runId]?.chatId);
  else openChat(id);
}

declare global {
  /** Called by the desktop app when a system notification is clicked (desktop/app/src/notify.rs). */
  var __clankerOpenChat: ((id: string) => void) | undefined;
}

/** Opens the chat of a tapped reply notification (see lib/notifications). */
export function ReplyNotifications() {
  useEffect(() => {
    if (!hasTauri()) return;
    globalThis.__clankerOpenChat = (id) => {
      if (typeof id === 'string') openNotified(id);
    };
    return () => {
      globalThis.__clankerOpenChat = undefined;
    };
  }, []);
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
  }, []);
  return null;
}
