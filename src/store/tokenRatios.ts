import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { mirror } from '@/lib/mirror';
import { jsonFileStorage } from '@/lib/storage';

/** Clanker's estimates for a model's requests and what the server counted for them, added up. */
type Counted = { estimate: number; actual: number };

// Older requests count for less with each new one, so the ratio follows how the model is used now.
const DECAY = 0.95;
// Requests smaller than this say little about a long chat.
const MIN_ESTIMATE = 2000;

/** How many real tokens one estimated token stands for, by model, learned from every request (see lib/contextSize). */
export const useTokenRatios = create<{ models: Record<string, Counted> }>()(
  persist(() => ({ models: {} as Record<string, Counted> }), { name: 'token-ratios', storage: jsonFileStorage })
);

mirror('token-ratios', useTokenRatios);

export function learnRatio(model: string, estimate: number, actual: number) {
  if (estimate < MIN_ESTIMATE) return;
  useTokenRatios.setState(({ models }) => {
    const before = models[model] ?? { estimate: 0, actual: 0 };
    return { models: { ...models, [model]: { estimate: before.estimate * DECAY + estimate, actual: before.actual * DECAY + actual } } };
  });
}

/** The model's usual ratio, once it has answered anything. */
export function learnedRatio(model: string) {
  const counted = useTokenRatios.getState().models[model];
  return counted && counted.actual / counted.estimate;
}
