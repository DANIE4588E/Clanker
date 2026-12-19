import { create } from 'zustand';
import { deleteAttachment } from '@/lib/attachments';
import { interruptContent } from '@/lib/chatIndex';
import { mirror } from '@/lib/mirror';
import { uid } from '@/lib/storage';
import { imagesOf, type Message } from './chats';
import { useWorkbench } from './workbench';

/**
 * Side chats (the desktop workbench's Side chat tab): questions about a chat, asked beside it, that
 * never become part of it. Each chat has one thread. Kept in the page's own storage, like the
 * workbench, rather than with the chats: they're the desktop window's, and don't sync.
 */

/**
 * A side chat's message: the same as a chat's, so it shows the same (see MessageBubble). A question
 * carries its quotes at the top of its text as markdown blockquotes (see lib/quotes).
 */
export type SideMessage = Message;

type SideChat = {
  messages: SideMessage[];
  /** Text picked from the chat to ask about, waiting in the box for the next question. */
  quotes: string[];
  /** Reasoning effort chosen for this thread's answers; unset follows the model's setting. */
  effort?: string;
  updatedAt: number;
};

const KEY = 'clanker-side-chats';
/** The most threads kept; the ones used longest ago go first. */
const MAX_THREADS = 60;
const storage = () => (typeof localStorage === 'undefined' ? null : localStorage);

/** A message as saved, settled: a reply being written when the window closed can never finish. */
function revive(m: SideMessage & { text?: string }, savedAt: number): SideMessage {
  // Messages saved before they had steps and thoughts were only text.
  const { text, ...rest } = m;
  const message: SideMessage = m.content ? m : { ...rest, createdAt: savedAt, content: text ? [{ type: 'text', text }] : [] };
  return message.status === 'streaming'
    ? { ...message, status: 'done', content: interruptContent(message.content), interrupted: 'Interrupted when the app closed' }
    : message;
}

function load(): Record<string, SideChat> {
  try {
    const raw = storage()?.getItem(KEY);
    if (!raw) return {};
    const saved = JSON.parse(raw) as Record<string, SideChat>;
    for (const chat of Object.values(saved)) {
      chat.quotes ??= [];
      chat.messages = (chat.messages ?? []).map((m) => revive(m, chat.updatedAt));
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
  add: (chatId: string, message: Omit<SideMessage, 'id' | 'createdAt'>) => string;
  update: (chatId: string, messageId: string, patch: Partial<SideMessage>) => void;
  /** Takes messages away from the end, from `messageId` on. */
  truncate: (chatId: string, messageId: string) => void;
  clear: (chatId: string) => void;
  addQuote: (chatId: string, text: string) => void;
  setQuotes: (chatId: string, quotes: string[]) => void;
  /** Picks the reasoning effort for this thread alone; undefined goes back to the model's setting. */
  setEffort: (chatId: string, effort: string | undefined) => void;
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
    // Steps can hold long results: when they don't all fit, the threads used longest ago go.
    for (let n = threads.length; ; n = Math.floor(n / 2)) {
      try {
        storage()?.setItem(KEY, JSON.stringify(Object.fromEntries(threads.slice(0, n))));
        return;
      } catch {
        // Storage off, or one thread too big for it: the threads last until the window closes.
        if (n <= 1) return;
      }
    }
  };
  return {
    chats: load(),
    add: (chatId, message) => {
      const id = uid();
      patch(chatId, (c) => ({ messages: [...c.messages, { ...message, id, createdAt: Date.now() }], updatedAt: Date.now() }));
      save();
      return id;
    },
    update: (chatId, messageId, changes) => {
      patch(chatId, (c) => ({ messages: c.messages.map((m) => (m.id === messageId ? { ...m, ...changes } : m)) }));
    },
    truncate: (chatId, messageId) => {
      const messages = get().chats[chatId]?.messages ?? [];
      const at = messages.findIndex((m) => m.id === messageId);
      if (at < 0) return;
      imagesOf(messages.slice(at)).forEach(deleteAttachment);
      patch(chatId, () => ({ messages: messages.slice(0, at), updatedAt: Date.now() }));
      save();
    },
    clear: (chatId) => {
      imagesOf(get().chats[chatId]?.messages ?? []).forEach(deleteAttachment);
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
    setEffort: (chatId, effort) => {
      patch(chatId, () => ({ effort, updatedAt: Date.now() }));
      save();
    },
    save,
  };
});

mirror('side-chats', useSideChats);

/** `chatId`'s side chat, or an empty one. */
export const sideChatOf = (s: SideChatsState, chatId: string | null) => (chatId && s.chats[chatId]) || EMPTY;

/** The chat whose workbench is on screen (see Workbench's boardKey), if it's a chat's: the side chat's. */
export function useSideChatId() {
  return useWorkbench((s) => (s.key.startsWith('chat:') ? s.key.slice('chat:'.length) : null));
}
