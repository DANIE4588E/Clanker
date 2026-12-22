import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { mirror } from '@/lib/mirror';
import { jsonFileStorage } from '@/lib/storage';

/**
 * What one widget saved: its JSON and when, so the oldest go first past the limit. `chat` is the chat
 * it was saved in; `local` marks one that stays on this device (saved in a temporary chat, a side chat
 * or outside a chat), which never syncs (see lib/devices/sources).
 */
export type SavedWidget = { json: string; at: number; chat?: string; local?: true };

// Kept small: a widget's state is progress (ticked items, answers, a slider's value), not data.
export const WIDGET_STATE_MAX = 64 * 1024;
const MAX_WIDGETS = 1000;

interface WidgetState {
  /** By widget key (the block's text, hashed). */
  saved: Record<string, SavedWidget>;
  save: (key: string, json: string, where?: { chat?: string; local?: boolean }) => void;
  /** Puts one in place as it is, as one from another device. */
  put: (key: string, saved: SavedWidget) => void;
  remove: (key: string) => void;
}

/** Past the limit, the ones saved longest ago go. */
function trimmed(saved: Record<string, SavedWidget>) {
  const keys = Object.keys(saved);
  if (keys.length > MAX_WIDGETS) {
    keys.sort((a, b) => saved[a].at - saved[b].at);
    for (const k of keys.slice(0, keys.length - MAX_WIDGETS)) delete saved[k];
  }
  return saved;
}

/**
 * What the user put into the chats' dynamic UI: what ```widget blocks saved with clanker.save()
 * and typed into their fields, quiz and flashcard progress, unsent answers to questions (see
 * lib/savedInput). It outlives the card, which goes when its row scrolls away, and the app, and
 * syncs to paired devices with its chat.
 */
export const useWidgetState = create<WidgetState>()(
  persist(
    (set) => ({
      saved: {},
      save: (key, json, where = {}) =>
        set((s) => {
          const entry: SavedWidget = { json, at: Date.now() };
          if (where.chat) entry.chat = where.chat;
          if (where.local) entry.local = true;
          return { saved: trimmed({ ...s.saved, [key]: entry }) };
        }),
      put: (key, saved) => set((s) => ({ saved: trimmed({ ...s.saved, [key]: saved }) })),
      remove: (key) =>
        set((s) => {
          if (!(key in s.saved)) return s;
          const { [key]: _gone, ...saved } = s.saved;
          return { saved };
        }),
    }),
    { name: 'widgets', storage: jsonFileStorage, partialize: (s) => ({ saved: s.saved }) }
  )
);

mirror('widgets', useWidgetState);
