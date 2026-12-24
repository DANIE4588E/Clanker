import type { Message } from '@/store/chats';
import { learnedRatio, learnRatio } from '@/store/tokenRatios';
import { optionsForModel } from './providers/modelOptions';
import type { Endpoint, StreamResult } from './providers/types';

/**
 * How big a request really is, in the model's tokens. Clanker estimates sizes from characters,
 * which comes out low for code, numbers and images, and leaves out what it doesn't count. So each
 * request's prompt count from the server is kept next to the estimate for it, and later estimates
 * are read against that: the size at the last request, plus the change since, scaled the same way.
 *
 * Models split text into tokens differently, so a count only holds for the model it came from. One
 * that has no count in a chat yet goes by its usual ratio in other chats, or failing that, by the
 * ratio of the model the chat ran on before.
 */
type Measure = { model: string; estimate: number; actual: number };

const measures = new Map<string, Measure>();

// How many real tokens one estimated token may stand for when the history grows or shrinks.
const MAX_SCALE = 3;

const bounded = (ratio: number) => Math.min(MAX_SCALE, Math.max(1, ratio));
const scaleOf = (m: Measure) => bounded(m.actual / Math.max(1, m.estimate));

function measureOf(key: string, model: string) {
  const m = measures.get(key);
  return m && m.model === model ? m : undefined;
}

/** The ratio to go by while the model has no count of its own under `key`. */
function guessedScale(key: string, model: string) {
  const learned = learnedRatio(model);
  if (learned) return bounded(learned);
  const other = measures.get(key);
  return other ? scaleOf(other) : 1;
}

/** Keeps what the server counted for a request (`actual`) next to its estimate, and learns the model's ratio from it. */
export function recordMeasure(key: string, model: string, estimate: number, actual: number | undefined) {
  if (!actual || actual <= 0 || estimate <= 0) return;
  measures.set(key, { model, estimate, actual });
  learnRatio(model, estimate, actual);
}

/**
 * Without a count of `model`'s under `key` from this session (after a restart, or a switch of
 * models), takes the last one a finished reply of the chat recorded: the model's own, else, with
 * nothing under `key` at all, whichever model's is latest.
 */
export function seedMeasure(key: string, model: string, messages: Message[]) {
  if (measureOf(key, model)) return;
  let other: Measure | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'assistant' || m.status === 'streaming') continue;
    for (const s of [...(m.steps ?? [])].reverse()) {
      const by = s.model ?? m.model;
      if (!by || !s.estimate || !s.input) continue;
      const measure = { model: by, estimate: s.estimate, actual: s.input };
      if (by === model) {
        measures.set(key, measure);
        return;
      }
      other ??= measure;
    }
  }
  if (other && !measures.has(key)) measures.set(key, other);
}

/** The models that wrote the chat's latest answered reply, in order. The endpoint is unknown on older replies. */
export function lastWriters(messages: Message[]): { model: string; endpointId?: string }[] {
  const m = messages.findLast((x) => x.role === 'assistant' && !!x.steps?.length);
  return (m?.steps ?? []).flatMap((s) => {
    const model = s.model ?? m?.model;
    if (!model) return [];
    return [{ model, endpointId: s.endpointId ?? (model === m?.model ? m?.endpointId : undefined) }];
  });
}

export function forgetMeasure(key: string) {
  measures.delete(key);
}

/** A request's size in real tokens, from its estimate. */
export function realTokens(key: string, model: string, estimate: number) {
  const m = measureOf(key, model);
  if (!m) return Math.round(estimate * guessedScale(key, model));
  return Math.max(0, Math.round(m.actual + (estimate - m.estimate) * scaleOf(m)));
}

/** The estimate a request would have at `real` tokens: realTokens the other way. */
export function estimateFor(key: string, model: string, real: number) {
  const m = measureOf(key, model);
  if (!m) return real / guessedScale(key, model);
  return m.estimate + (real - m.actual) / scaleOf(m);
}

/** The model's context window in tokens, where it's known. */
export const windowOf = (endpoint: Pick<Endpoint, 'contexts'>, model: string) => endpoint.contexts?.[model] || undefined;

// Room for the response when the model has no output cap of its own.
const DEFAULT_RESERVE = 32_768;

/**
 * When to compress, in real tokens of the whole request: past `trigger`, down to `target`. Both are
 * shares of the budget, and the trigger also leaves room in the window for the response.
 */
export function compressionLimits(
  endpoint: Pick<Endpoint, 'contexts' | 'modelOptions'>,
  model: string,
  budget: number,
  compression: { trigger: number; target: number }
) {
  let trigger = (budget * compression.trigger) / 100;
  const window = windowOf(endpoint, model);
  if (window) {
    const reserve = Math.min(optionsForModel(endpoint, model)?.maxOutputTokens ?? DEFAULT_RESERVE, Math.floor(window / 4));
    trigger = Math.min(trigger, window - reserve);
  }
  const target = Math.min((budget * compression.target) / 100, trigger);
  return { trigger, target };
}

// How close to the window a response that stopped at "length" must have come to have filled it.
const WINDOW_SLACK = 256;

/**
 * Why a response was cut off, when it was: `context` if it ran into the end of the context window,
 * `output` if it reached the cap on output tokens.
 */
export function cutOff(result: StreamResult, endpoint: Pick<Endpoint, 'contexts' | 'modelOptions'>, model: string) {
  if (result.truncated !== 'length') return result.truncated;
  const { input, output } = result.usage ?? {};
  const window = windowOf(endpoint, model);
  const counted = window != null && input != null && output != null;
  if (counted && input + output >= window - WINDOW_SLACK) return 'context';
  const maxOutput = optionsForModel(endpoint, model)?.maxOutputTokens;
  // Short of the cap that was asked for: the server's window ended, smaller than the one set here.
  if (maxOutput && output != null && output < maxOutput - WINDOW_SLACK) return 'context';
  // Short of the window: the cap was the server's own.
  if (counted) return 'output';
  // With nothing to go on, a server asked for no cap stopped where its window ended.
  return maxOutput ? 'output' : 'context';
}

export const OUTPUT_CUT_OFF = 'Cut off at the output token limit';
/** For a call in a response cut off at the output limit whose arguments don't parse. */
export const CALL_CUT_OFF = "Not run: the response reached the output token limit before this call's arguments were complete.";
export const WINDOW_FULL = 'The context window is full. Compact the chat with /compact, or start a new one.';
