import { getAdapter } from '@/lib/providers';
import { apiKeys } from '@/lib/storage';
import { messageText, useChats } from '@/store/chats';
import { resolveTaskModel, useSettings } from '@/store/settings';

export type PolishOptions = {
  conversationId?: string | null;
  raw: string;
  /** Known terms (names, identifiers) the tidy pass may correct spelling of. */
  terms?: string[];
  signal?: AbortSignal;
};

export const POLISH_SYSTEM =
  'You tidy dictated transcripts. Fix punctuation, capitalisation, spacing and the spelling of technical terms and names. ' +
  'Never rephrase, summarise, add or remove words or meaning. Keep the speaker\'s wording and paragraph breaks. ' +
  'Reply with the tidied transcript only, with no commentary or quotes.';

/** Removes reasoning blocks and stray code fences, then guards against a pass that dropped text. */
export function cleanPolished(raw: string, out: string) {
  const cleaned = out
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```[a-zA-Z]*\n?/, '')
    .replace(/```\s*$/, '')
    .trim();
  const base = raw.trim();
  if (!cleaned || cleaned.length < base.length * 0.6 || cleaned.length > base.length * 1.6) return base;
  return cleaned;
}

export function polishPrompt(raw: string, terms: string[] = []) {
  const known = terms.length ? `Known terms: ${terms.slice(0, 80).join(', ')}\n\n` : '';
  return `${known}Transcript:\n${raw.trim()}`;
}

/**
 * Optional tidy pass with the chat's text model (or the active one): fixes punctuation and the
 * spelling of known terms, never rephrases. Returns the raw transcript when anything looks off.
 */
export async function polishTranscript(opts: PolishOptions): Promise<string> {
  const raw = opts.raw.trim();
  if (!raw) return raw;
  const settings = useSettings.getState();
  const conv = opts.conversationId ? useChats.getState().conversations[opts.conversationId] : undefined;
  let endpoint = conv ? settings.endpoints.find((e) => e.id === conv.endpointId) : undefined;
  let model = conv?.model;
  if (!endpoint || !model) {
    const picked = resolveTaskModel(settings.endpoints, settings.active);
    if (!picked) throw new Error('No model is configured to polish with.');
    endpoint = picked.endpoint;
    model = picked.model;
  }
  const apiKey = (await apiKeys.get(endpoint.id)) ?? undefined;
  if (opts.signal?.aborted) throw new Error('Stopped.');
  const signal = opts.signal ?? new AbortController().signal;
  let out = '';
  await getAdapter(endpoint.type).stream({
    endpoint,
    apiKey,
    model,
    effort: endpoint.efforts?.[model]?.[0],
    signal,
    system: POLISH_SYSTEM,
    messages: [{ role: 'user', images: [], text: polishPrompt(raw, opts.terms) }],
    onToken: (t) => {
      out += t;
    },
  });
  return cleanPolished(raw, out);
}

/** Terms to show the polish pass: the vocabulary prompt plus recent chat text. */
export function polishTerms(conversationId: string | null | undefined, draft: string) {
  const settings = useSettings.getState();
  const terms = [...settings.voice.vocabulary];
  const conv = conversationId ? useChats.getState().conversations[conversationId] : undefined;
  const messages = conv?.messages ?? [];
  for (let i = messages.length - 1; i >= 0 && i >= messages.length - 4; i--) {
    if (messages[i].role !== 'user') continue;
    const text = messageText(messages[i]);
    for (const m of text.matchAll(/\b[A-Za-z][\w]*(?:[._/#@-][\w]+)+\b/g)) terms.push(m[0]);
  }
  for (const m of draft.matchAll(/\b[A-Za-z][\w]*(?:[._/#@-][\w]+)+\b/g)) terms.push(m[0]);
  return Array.from(new Set(terms)).slice(0, 80);
}
