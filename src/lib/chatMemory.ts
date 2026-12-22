import { AppState, Platform } from 'react-native';
import { useChats } from '@/store/chats';
import { useUI } from '@/store/ui';
import { onEntriesLoaded, releaseLoaded } from './storage';

/**
 * Lets go of chats that were read from disk and aren't in use any more. Each is read the first time
 * something needs its messages (see lib/storage), and used to stay in memory until the app closed:
 * one search, or a sync, left every chat there.
 */

/** Chats kept besides those on screen, so going back and forth between a few doesn't read them again. */
const KEEP = Platform.OS === 'web' ? 16 : 6;
/** Long enough for whatever read a chat to be done with it. */
const DELAY_MS = 10_000;

/** The chats on screen, or under the screens over them. */
function onScreen(): (id: string) => boolean {
  const { currentId, visibleChatId, layers } = useUI.getState();
  const ids = new Set([currentId, visibleChatId, ...layers.map((l) => l.beneath.currentId)]);
  return (id) => ids.has(id);
}

export function startChatMemory(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const trim = (max: number) => {
    clearTimeout(timer);
    timer = undefined;
    releaseLoaded('chats', max, onScreen(), useChats.getState().conversations);
  };
  const off = onEntriesLoaded('chats', () => (timer ??= setTimeout(() => trim(KEEP), DELAY_MS)));
  // A phone closes background apps that hold the most memory first.
  const state = AppState.addEventListener('change', (s) => {
    if (s === 'background' && Platform.OS !== 'web') trim(0);
  });
  return () => {
    off();
    state.remove();
    clearTimeout(timer);
  };
}
