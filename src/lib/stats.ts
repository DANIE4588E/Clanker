import { useChats, type Message, type ReplyStats, type StepStats } from '@/store/chats';
import { CHARS_PER_TOKEN } from './context';
import { orchestrationOf, stepModel, type AttributedStep, type Role } from './orchestrationView';
import type { StreamUsage } from './providers';

/** How many of the chat's latest model responses the shown numbers average over. */
const WINDOW = 10;

// Responses that streamed in quicker than this (a tool call sent whole) can't be timed.
const MIN_MS = 100;

/**
 * What made a response: which role of the run it came from, the model and endpoint that served it,
 * and why that role had the turn (see lib/orchestration). A chat that runs one model on one role
 * passes nothing, and its steps stay exactly as they were.
 */
export type StepOrigin = { model?: string; endpointId?: string; role?: Role; reason?: string };

/** Only the fields that were said, so a step carries no empty keys for what nobody recorded. */
function originFields(origin: StepOrigin | undefined): StepOrigin {
  if (!origin) return {};
  return {
    ...(origin.model ? { model: origin.model } : {}),
    ...(origin.endpointId ? { endpointId: origin.endpointId } : {}),
    ...(origin.role ? { role: origin.role } : {}),
    ...(origin.reason ? { reason: origin.reason } : {}),
  };
}

/**
 * A response's numbers: the server's own decode count and time where it reports them, otherwise
 * the time from its first streamed chunk to its end, over the tokens it reported or, failing
 * that, an estimate from the characters that streamed. Say who ran it to `recordStep`, so a reply
 * worked by two roles on two models can be told apart afterwards.
 */
export function stepStats(usage: StreamUsage | undefined, chars: number, streamedMs: number): StepStats | null {
  const tokens = usage?.output ?? Math.ceil(chars / CHARS_PER_TOKEN);
  const ms = usage?.output != null && usage.decodeMs ? usage.decodeMs : streamedMs;
  if (!tokens && usage?.input == null) return null;
  return {
    tokens,
    ms: ms >= MIN_MS ? Math.round(ms) : 0,
    ...(usage?.input != null ? { input: usage.input } : {}),
    ...(usage?.input != null && usage.cached != null ? { cached: usage.cached } : {}),
  };
}

/**
 * Tokens per second over the steps' combined time, so a long response counts for more than a short
 * one, and the share of their prompt tokens the server had cached; each left out when no step
 * reported what it needs. Give it one model's steps: a speed averaged over two models is no
 * model's speed (see the window `recordStep` keeps).
 */
export function replyStats(steps: StepStats[]): ReplyStats {
  const timed = steps.filter((s) => s.ms > 0);
  const ms = timed.reduce((n, s) => n + s.ms, 0);
  const known = steps.filter((s) => s.input && s.cached != null);
  const input = known.reduce((n, s) => n + s.input!, 0);
  return {
    ...(ms ? { tokensPerSec: (timed.reduce((n, s) => n + s.tokens, 0) / ms) * 1000 } : {}),
    ...(input ? { cacheHit: known.reduce((n, s) => n + s.cached!, 0) / input } : {}),
  };
}

/**
 * The newest WINDOW steps of the reply — `steps`, with the one just recorded — and those before it
 * that one model served. Read back from the reply rather than over the whole chat.
 */
function recentOfModel(messages: Message[], end: number, steps: StepStats[], replyModel: string | undefined, model: string | undefined): StepStats[] {
  const mine = (list: StepStats[], own: string | undefined) => list.filter((s) => stepModel(s as AttributedStep, own) === model);
  let recent = mine(steps, replyModel).slice(-WINDOW);
  for (let i = end - 1; i >= 0 && recent.length < WINDOW; i--) {
    const m = messages[i];
    if (m.role !== 'assistant' || !m.steps?.length) continue;
    // Not just replies made on this model: an orchestrated reply carries several models' steps.
    const earlier = mine(m.steps, m.model);
    if (earlier.length) recent = [...earlier, ...recent].slice(-WINDOW);
  }
  return recent;
}

/**
 * Adds a response's numbers to the reply, and the speed and cache numbers over the chat's latest
 * responses served by the same model. The reply keeps every response, whichever model ran it, so
 * its totals are the whole reply's; only what the shown tok/s and cache figures average changes.
 */
export function recordStep(conversationId: string, replyId: string, step: StepStats, origin?: StepOrigin) {
  const messages = useChats.getState().conversations[conversationId]?.messages ?? [];
  const end = messages.findIndex((m) => m.id === replyId);
  if (end < 0) return;
  const reply = messages[end];
  // What the reply is running under fills in what the caller didn't pass, so a step is credited to
  // the role and model that made it even where the loop has no attribution of its own to hand over.
  // What the step carries itself always wins: it was said by the loop that ran it.
  const now = orchestrationOf(reply);
  const own = originFields(step);
  const made = {
    ...step,
    ...originFields(now ? { model: now.model, role: now.role, reason: now.reason } : undefined),
    ...originFields(origin),
    ...own,
  };
  const steps = [...(reply.steps ?? []), made];
  useChats.getState().updateMessage(conversationId, replyId, {
    steps,
    stats: replyStats(recentOfModel(messages, end, steps, reply.model, stepModel(made, reply.model))),
  });
}

export function formatStats(stats: ReplyStats | undefined, opts: { speed: boolean; cache: boolean }) {
  const parts: string[] = [];
  if (opts.speed && stats?.tokensPerSec != null) parts.push(`${stats.tokensPerSec.toFixed(stats.tokensPerSec < 10 ? 1 : 0)} tok/s`);
  if (opts.cache && stats?.cacheHit != null) parts.push(`${Math.round(stats.cacheHit * 100)}% cached`);
  return parts.join(' · ');
}
