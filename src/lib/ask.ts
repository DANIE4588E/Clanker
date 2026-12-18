import { usePathname } from 'expo-router';
import { useEffect, useRef } from 'react';
import { isWorkbenchPath } from '@/components/desktop/workbench/screen';
import { messageCount, useChats } from '@/store/chats';
import { useSideChatId, useSideChats } from '@/store/sideChats';
import { useWorkbench } from '@/store/workbench';
import { addAskListener, setSideChatAvailable } from '../../modules/clanker-selection';

/**
 * "Ask Clanker" and "Ask in side chat" on text picked from the chat: the phone's selection toolbar
 * reports them through the native module; the desktop app's (components/desktop/SelectionMenu)
 * through askAbout and askInSideChat.
 */

const listeners = new Set<(text: string) => void>();

/** Puts `text` in the chat box on screen as a quote, to ask about it. */
export function askAbout(text: string) {
  for (const listener of listeners) listener(text);
}

/** Calls back with the text the user picks "Ask Clanker" for, from either toolbar; returns the unsubscribe. */
export function onAsk(listener: (text: string) => void) {
  listeners.add(listener);
  const native = addAskListener((text, target) => {
    if (target === 'chat') listener(text);
  });
  return () => {
    listeners.delete(listener);
    native();
  };
}

/** Quotes `text` in `chatId`'s side chat and brings its tab up in the workbench (the phone's drawer slides in). */
export function askInSideChat(chatId: string, text: string) {
  useWorkbench.getState().openTab({ kind: 'side' });
  useSideChats.getState().addQuote(chatId, text);
}

/** The chat whose side chat text picked on screen can be asked in: one that's open and started. */
export function useSideChatToAsk() {
  const path = usePathname();
  const chatId = useSideChatId();
  const started = useChats((s) => {
    const c = chatId ? s.conversations[chatId] : undefined;
    return !!c && messageCount(c) > 0;
  });
  return isWorkbenchPath(path) && chatId && started ? chatId : null;
}

/**
 * The phone's selection toolbar offers "Ask in side chat" while the screen has one, and quotes the
 * text there when it's picked. Mounted once, beside the workbench drawer.
 */
export function useNativeSideChatAsk() {
  const chatId = useSideChatToAsk();
  const current = useRef(chatId);
  useEffect(() => {
    current.current = chatId;
    setSideChatAvailable(!!chatId);
  }, [chatId]);
  useEffect(() => () => setSideChatAvailable(false), []);
  useEffect(
    () =>
      addAskListener((text, target) => {
        if (target === 'side' && current.current) askInSideChat(current.current, text);
      }),
    []
  );
}
