import { create } from 'zustand';
import { mirror } from '@/lib/mirror';
import { uid } from '@/lib/storage';

/**
 * Questions and notices that come from the app's work rather than from the screen being used (a
 * reply wants to run a command on a paired computer). They show wherever the app is open, the
 * desktop window and the web version alike, and the first answer counts (components/Asks).
 */
export type Ask = {
  id: string;
  title: string;
  message: string;
  /** Buttons to answer with; a notice, with just OK, when there are none. */
  choices?: { label: string; icon: 'check' | 'check-circle' | 'x'; value: string }[];
  /** A computer session's question: the orb shows it too, and can answer it. */
  source?: 'computer';
};

interface AsksState {
  /** Not answered yet, oldest first. */
  asks: Ask[];
  /** Null: closed without choosing. */
  answer: (id: string, value: string | null) => void;
}

const waiting = new Map<string, (value: string | null) => void>();

export const useAsks = create<AsksState>()((set) => ({
  asks: [],
  answer: (id, value) => {
    set((s) => ({ asks: s.asks.filter((a) => a.id !== id) }));
    waiting.get(id)?.(value);
    waiting.delete(id);
  },
}));

mirror('asks', useAsks);

/** Shows a question everywhere and waits for its answer; null when it's closed without one. */
export function askEverywhere(ask: Omit<Ask, 'id'>): Promise<string | null> {
  const id = uid();
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    useAsks.setState((s) => ({ asks: [...s.asks, { ...ask, id }] }));
  });
}
