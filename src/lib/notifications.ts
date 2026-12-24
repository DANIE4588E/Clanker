import { AppState, Platform } from 'react-native';
import { Notifications } from '@/lib/expoNotifications';
import { hasTauri, invoke } from '@/platform/tauri';
import { messageText, useChats } from '@/store/chats';
import { useSettings } from '@/store/settings';
import { withoutNotes } from './notes';
import { chatInFront, webInFront } from './presence';

/**
 * A reply that finishes, or stops to ask the user something, while the app is in the background
 * (the user switched away, or the agent is operating other apps) is announced with a notification.
 * Tapping it opens the chat (components/ReplyNotifications).
 *
 * The desktop app shows a system notification instead (desktop/app/src/notify.rs: a Windows toast
 * or a macOS banner) whenever its window isn't the one in front: minimized, hidden in the tray, or
 * behind another app. The web version in front counts as well (lib/presence).
 *
 * A workflow whose agent asks something, or that fails, is announced the same way and opens its run
 * (`workflow:<run id>` in place of the chat's id). With the app on screen, components/WorkflowNotices
 * says so instead.
 *
 * What the always-on agent sends comes unasked, so it's announced with the app on screen too, unless
 * the chat it's in is the one open.
 *
 * Settings → General → Notifications turns all of it off.
 */

const CHANNEL = 'replies';
const AGENT_CHANNEL = 'agent';
const BODY_MAX = 200;

let ready: Promise<void> | null = null;

function setUp(Notifications: typeof import('expo-notifications')) {
  ready ??= (async () => {
    // In the foreground the chat shows the reply itself.
    Notifications.setNotificationHandler({
      handleNotification: async (n) => {
        const show = AppState.currentState !== 'active' || n.request.content.data?.agent === true;
        return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
      },
    });
    // Android 13+ only shows the permission prompt once a channel exists.
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(CHANNEL, {
        name: 'Replies',
        description: 'When a reply finishes or has a question while Clanker is in the background',
        importance: Notifications.AndroidImportance.HIGH,
      });
      await Notifications.setNotificationChannelAsync(AGENT_CHANNEL, {
        name: 'Always-on agent',
        description: 'When the agent sends something or needs you',
        importance: Notifications.AndroidImportance.HIGH,
      });
    }
  })().catch(() => {});
  return ready;
}

let asked = false;

async function requestPermission(Notifications: typeof import('expo-notifications')) {
  await setUp(Notifications);
  try {
    const { status, canAskAgain } = await Notifications.getPermissionsAsync();
    if (status === 'undetermined' && canAskAgain) await Notifications.requestPermissionsAsync();
  } catch {
    // Not available in this build; replies just go unannounced.
  }
}

/** Asks for permission to notify, once per launch and only if never answered: on the first reply or once there's an agent, when it's clear what for. */
export async function askToNotify() {
  if (asked || !Notifications || !useSettings.getState().notifications) return;
  asked = true;
  await requestPermission(Notifications);
}

/** Turns notifications on or off; turning them on asks for permission if it was never answered. */
export function setNotificationsEnabled(on: boolean) {
  useSettings.getState().setNotifications(on);
  if (on && Notifications) {
    asked = true;
    void requestPermission(Notifications);
  }
}

/** Whether the user can see the app now, so the chat shows the reply itself. */
function onScreen() {
  if (webInFront()) return true;
  if (hasTauri()) return typeof document !== 'undefined' && document.visibilityState === 'visible' && document.hasFocus();
  return AppState.currentState === 'active';
}

function preview(text: string) {
  const line = text.replace(/[*`#>]+/g, '').replace(/\s+/g, ' ').trim();
  return line.length > BODY_MAX ? `${line.slice(0, BODY_MAX).trimEnd()}…` : line;
}

/** `agentItem`: the id of what the always-on agent sent. Each of those is announced on its own. */
async function notify(conversationId: string, title: string, body: string, agentItem?: string) {
  if (!useSettings.getState().notifications) return;
  if (hasTauri()) {
    // Turned off in the system's notification settings, or not supported on this system: the reply just goes unannounced.
    await invoke('notify', { title, body, chatId: conversationId }).catch(() => {});
    return;
  }
  if (!Notifications) return;
  await setUp(Notifications);
  try {
    await Notifications.scheduleNotificationAsync({
      // One per chat: a newer one replaces the one before.
      identifier: agentItem ? `agent:${agentItem}` : conversationId,
      content: { title, body, data: { conversationId, ...(agentItem ? { agent: true } : {}) } },
      trigger: Platform.OS === 'android' ? { channelId: agentItem ? AGENT_CHANNEL : CHANNEL } : null,
    });
  } catch {
    // Permission denied, or not available in this build.
  }
}

/** Announces the finished reply, unless the app is on screen. */
export async function notifyReplyFinished(conversationId: string, messageId: string) {
  if (onScreen()) return;
  const conversation = useChats.getState().conversations[conversationId];
  const message = conversation?.messages.find((m) => m.id === messageId);
  if (!conversation || !message) return;
  const body =
    message.status === 'error' ? `Couldn't finish: ${message.error ?? 'something went wrong.'}` : preview(withoutNotes(messageText(message))) || 'Done.';
  await notify(conversationId, conversation.title, body);
}

/** Announces that a reply is waiting on the user's answer, unless the app is on screen. */
export async function notifyQuestion(conversationId: string, question: string) {
  if (onScreen()) return;
  const conversation = useChats.getState().conversations[conversationId];
  if (conversation) await notify(conversationId, conversation.title, preview(question));
}

/** Announces what the always-on agent sent or asks for, unless the user has that chat open in front of them. */
export async function notifyAgent(chatId: string, title: string, item: { id: string; text: string }) {
  if (onScreen() && chatInFront(chatId)) return;
  await notify(chatId, title, preview(withoutNotes(item.text)), item.id);
}

const WORKFLOW = 'workflow:';

/** The workflow run a notification's id is for, or null when it's a chat's. */
export const workflowRunOf = (id: string) => (id.startsWith(WORKFLOW) ? id.slice(WORKFLOW.length) : null);

/** Announces that a workflow run needs the user (a question, a failure), unless the app is on screen. */
export async function notifyWorkflow(runId: string, title: string, body: string) {
  if (onScreen()) return;
  await notify(WORKFLOW + runId, title, preview(body));
}
