import { create } from 'zustand';
import { uid } from '@/lib/storage';
import { useWorkbench } from './workbench';

/**
 * Side chats (the desktop workbench's Side chat tab): questions about a chat, asked beside it, that
 * never become part of it. Each chat has one thread. Kept in the page's own storage, like the
 * workbench, rather than with the chats: they're the desktop window's, and don't sync.
 */

export type SideMessage = {
  id: string;
  role: 'user' | 'assistant';
  /** A question carries its quotes at the top as markdown blockquotes (see lib/quotes). */
  text: string;
  status: 'streaming' | 'done' | 'error';
  error?: string;
  /** Why a reply ended early: stopped by the user, or cut off when the app closed. */
  interrupted?: string;
  /** The model that answered. */
  model?: string;
};

type SideChat = {
  messages: SideMessage[];
  /** Text picked from the chat to ask about, waiting in the box for the next question. */
  quotes: string[];
  updatedAt: number;
};

const KEY = 'clanker-side-chats';
/** The most threads kept; the ones used longest ago go first. */
const MAX_THREADS = 60;
const storage = () => (typeof localStorage === 'undefined' ? null : localStorage);

function load(): Record<string, SideChat> {
  try {
    const raw = storage()?.getItem(KEY);
    if (!raw) return {};
    const saved = JSON.parse(raw) as Record<string, SideChat>;
    // A reply being written when the window closed can never finish.
    for (const chat of Object.values(saved)) {
      chat.quotes ??= [];
      chat.messages = (chat.messages ?? []).map((m) =>
        m.status === 'streaming' ? { ...m, status: 'done', interrupted: 'Interrupted when the app closed' } : m
      );
    }
    return saved;
  } catch {
    // A broken save starts over.
    return {};
  }
}

const EMPTY: SideChat = { messages: [], quotes: [], updatedAt: 0 };

interface SideChatsState {
  chats: Record<string, SideChat>;
  /** Adds a message to `chatId`'s thread; returns its id. */
  add: (chatId: string, message: Omit<SideMessage, 'id'>) => string;
  update: (chatId: string, messageId: string, patch: Partial<SideMessage>) => void;
  /** Takes messages away from the end, from `messageId` on. */
  truncate: (chatId: string, messageId: string) => void;
  clear: (chatId: string) => void;
  addQuote: (chatId: string, text: string) => void;
  setQuotes: (chatId: string, quotes: string[]) => void;
  /** Writes the threads to storage. Streaming replies call it once they end, not per token. */
  save: () => void;
}

export const useSideChats = create<SideChatsState>()((set, get) => {
  const patch = (chatId: string, fn: (c: SideChat) => Partial<SideChat>) =>
    set((s) => {
      const chat = s.chats[chatId] ?? EMPTY;
      return { chats: { ...s.chats, [chatId]: { ...chat, ...fn(chat) } } };
    });
  const save = () => {
    const threads = Object.entries(get().chats)
      .filter(([, c]) => c.messages.length || c.quotes.length)
      .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_THREADS);
    try {
      storage()?.setItem(KEY, JSON.stringify(Object.fromEntries(threads)));
    } catch {
      // Storage full or off: the threads last until the window closes.
    }
  };
  return {
    chats: load(),
    add: (chatId, message) => {
      const id = uid();
      patch(chatId, (c) => ({ messages: [...c.messages, { ...message, id }], updatedAt: Date.now() }));
      save();
      return id;
    },
    update: (chatId, messageId, changes) => {
      patch(chatId, (c) => ({ messages: c.messages.map((m) => (m.id === messageId ? { ...m, ...changes } : m)) }));
    },
    truncate: (chatId, messageId) => {
      patch(chatId, (c) => {
        const at = c.messages.findIndex((m) => m.id === messageId);
        return at < 0 ? {} : { messages: c.messages.slice(0, at), updatedAt: Date.now() };
      });
      save();
    },
    clear: (chatId) => {
      patch(chatId, () => ({ messages: [], updatedAt: Date.now() }));
      save();
    },
    addQuote: (chatId, text) => {
      patch(chatId, (c) => ({ quotes: c.quotes.includes(text) ? c.quotes : [...c.quotes, text], updatedAt: Date.now() }));
      save();
    },
    setQuotes: (chatId, quotes) => {
      patch(chatId, () => ({ quotes }));
      save();
    },
    save,
  };
});

/** `chatId`'s side chat, or an empty one. */
export const sideChatOf = (s: SideChatsState, chatId: string | null) => (chatId && s.chats[chatId]) || EMPTY;

/** The chat whose workbench is on screen (see Workbench's boardKey), if it's a chat's: the side chat's. */
export function useSideChatId() {
  return useWorkbench((s) => (s.key.startsWith('chat:') ? s.key.slice('chat:'.length) : null));
}
