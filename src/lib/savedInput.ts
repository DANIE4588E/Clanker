import { useCallback, useEffect, useRef, useState } from 'react';
import { useChats } from '@/store/chats';
import { useWidgetState, WIDGET_STATE_MAX } from '@/store/widgets';

/** How long typing settles before it's saved. */
const SAVE_MS = 300;

/**
 * Where something put into a chat's dynamic UI is kept: a temporary chat's, and what's outside a
 * chat (a side chat's, a plan sheet's), stays on this device; the rest syncs with its chat.
 */
export function inputPlace(chat: string | undefined) {
  return { chat, local: !chat || useChats.getState().conversations[chat]?.memory === false };
}

function parse<T>(json: string | undefined): T | undefined {
  if (json === undefined) return undefined;
  try {
    return (JSON.parse(json) as T) ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * State for what the user puts into a card in the chat (a quiz, a question, plan feedback). It
 * outlives the card and the app, syncs to paired devices with its chat (see store/widgets), and
 * takes what another device put in. `clear` forgets it, once it has been sent.
 */
export function useSavedInput<T>(key: string, chat: string | undefined, initial: () => T) {
  const [first] = useState(() => {
    const json = useWidgetState.getState().saved[key]?.json;
    return { json, value: parse<T>(json) ?? initial() };
  });
  const [value, setValue] = useState<T>(first.value);
  const live = useRef({ value, json: first.json, key, chat, timer: null as ReturnType<typeof setTimeout> | null, mounted: true });
  useEffect(() => {
    live.current.key = key;
    live.current.chat = chat;
  }, [key, chat]);

  const flush = useCallback(() => {
    const now = live.current;
    if (now.timer) clearTimeout(now.timer);
    now.timer = null;
    const json = JSON.stringify(now.value);
    if (json === now.json || json.length > WIDGET_STATE_MAX) return;
    now.json = json;
    useWidgetState.getState().save(now.key, json, inputPlace(now.chat));
  }, []);

  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      const now = live.current;
      const v = typeof next === 'function' ? (next as (prev: T) => T)(now.value) : next;
      if (Object.is(v, now.value)) return;
      now.value = v;
      setValue(v);
      if (now.timer) clearTimeout(now.timer);
      // A card that has gone (an answer graded after it scrolled away) saves at once.
      if (now.mounted) now.timer = setTimeout(flush, SAVE_MS);
      else flush();
    },
    [flush]
  );

  const clear = useCallback(() => {
    const now = live.current;
    if (now.timer) clearTimeout(now.timer);
    now.timer = null;
    useWidgetState.getState().remove(now.key);
  }, []);

  // Saved by another device, or by the same card shown somewhere else.
  useEffect(() => {
    const take = () => {
      const now = live.current;
      const stored = useWidgetState.getState().saved[key]?.json;
      // Typing not yet saved is newer than what came in.
      if (stored === undefined || stored === now.json || now.timer) return;
      now.json = stored;
      const v = parse<T>(stored);
      if (v === undefined) return;
      now.value = v;
      setValue(v);
    };
    take();
    return useWidgetState.subscribe(take);
  }, [key]);

  useEffect(() => {
    const now = live.current;
    now.mounted = true;
    return () => {
      now.mounted = false;
      if (now.timer) flush();
    };
  }, [flush]);

  return [value, set, clear] as const;
}
