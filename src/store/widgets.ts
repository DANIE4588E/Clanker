import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { mirror } from '@/lib/mirror';
import { jsonFileStorage } from '@/lib/storage';

/** What one widget saved: its JSON and when, so the oldest go first past the limit. */
type Saved = { json: string; at: number };

// Kept small: a widget's state is progress (ticked items, answers, a slider's value), not data.
export const WIDGET_STATE_MAX = 64 * 1024;
const MAX_WIDGETS = 300;

interface WidgetState {
  /** By widget key (the block's text, hashed). */
  saved: Record<string, Saved>;
  save: (key: string, json: string) => void;
}

/**
 * What the chat's ```widget blocks saved with clanker.save(): a checklist's ticks, a quiz's
 * answers. It outlives the widget's web view, which goes when its row scrolls away, and the app.
 */
export const useWidgetState = create<WidgetState>()(
  persist(
    (set) => ({
      saved: {},
      save: (key, json) =>
        set((s) => {
          const saved = { ...s.saved, [key]: { json, at: Date.now() } };
          const keys = Object.keys(saved);
          if (keys.length > MAX_WIDGETS) {
            keys.sort((a, b) => saved[a].at - saved[b].at);
            for (const k of keys.slice(0, keys.length - MAX_WIDGETS)) delete saved[k];
          }
          return { saved };
        }),
    }),
    { name: 'widgets', storage: jsonFileStorage, partialize: (s) => ({ saved: s.saved }) }
  )
);

mirror('widgets', useWidgetState);
