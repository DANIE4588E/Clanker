import { AppState } from 'react-native';
import { isWebClient } from '@/platform/desktop';
import { isEngine, onMessage, post } from '@/platform/link';
import { useUI } from '@/store/ui';
import { onClientGone, onResynced } from './mirror';

/**
 * Where the user is looking. Replies finish in the desktop app's page, which can be hidden while
 * the chat is being read in the web version: then there's nothing to announce, or to mark unread.
 */
type Presence = { focused: boolean; chat: string | null };

const pages = new Map<string, Presence>();

if (isEngine()) {
  onMessage('presence', (m) => void pages.set(m.from, { focused: m.focused, chat: m.chat }));
  onClientGone((client) => void pages.delete(client));
}

/** Whether a page of the web version is in front of the user. */
export const webInFront = () => [...pages.values()].some((p) => p.focused);

/** Whether the user has the chat open in front of them, in this page or in the web version. */
export function chatInFront(id: string) {
  const { currentId, visibleChatId } = useUI.getState();
  if (AppState.currentState === 'active' && id === currentId && id === visibleChatId) return true;
  return [...pages.values()].some((p) => p.focused && p.chat === id);
}

let started = false;

/** In the web version: keeps the desktop app's page told of what's in front here. */
export function startPresence() {
  if (started || !isWebClient()) return;
  started = true;
  let last = '';
  const tell = (again = false) => {
    const { currentId, visibleChatId } = useUI.getState();
    const now: Presence = {
      focused: document.visibilityState === 'visible' && document.hasFocus(),
      chat: currentId && currentId === visibleChatId ? currentId : null,
    };
    const text = JSON.stringify(now);
    if (text === last && !again) return;
    last = text;
    try {
      post({ t: 'presence', ...now });
    } catch {
      // Not connected right now; it's told again once it is.
      last = '';
    }
  };
  window.addEventListener('focus', () => tell());
  window.addEventListener('blur', () => tell());
  document.addEventListener('visibilitychange', () => tell());
  useUI.subscribe((s, prev) => {
    if (s.currentId !== prev.currentId || s.visibleChatId !== prev.visibleChatId) tell();
  });
  onResynced(() => tell(true));
  tell();
}
