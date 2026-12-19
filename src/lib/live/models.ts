import { isDesktop } from '@/platform/desktop';

/**
 * Realtime models that can drive a live computer-use session (speech in, screen frames in,
 * speech and tool calls out). Live mode needs an OpenAI or Gemini endpoint with an API key;
 * subscription logins don't include the realtime APIs.
 */

export type LiveProvider = 'openai' | 'gemini';

export type LiveModelDef = {
  id: string;
  provider: LiveProvider;
  name: string;
  note: string;
};

export const LIVE_MODELS: LiveModelDef[] = [
  { id: 'gpt-realtime', provider: 'openai', name: 'GPT Realtime', note: 'Full-size realtime voice and vision; best at following screen tasks' },
  { id: 'gpt-realtime-mini', provider: 'openai', name: 'GPT Realtime Mini', note: 'Cheaper and quicker; good for simple screen work' },
  { id: 'gemini-live-1', provider: 'gemini', name: 'Gemini Live', note: 'Gemini Live over the Live API: hears you, sees the screen, calls the computer tools' },
  { id: 'gemini-2.5-flash-native-audio-preview-12-2025', provider: 'gemini', name: 'Gemini 2.5 Flash Live', note: 'Preview native-audio model over the Gemini Live API' },
];

export function defaultLiveModel(provider: LiveProvider) {
  return LIVE_MODELS.find((m) => m.provider === provider)?.id ?? LIVE_MODELS[0].id;
}

export function liveModelDef(id: string): LiveModelDef | undefined {
  return LIVE_MODELS.find((m) => m.id === id);
}

export function liveProviderOf(id: string): LiveProvider {
  const def = liveModelDef(id);
  if (def) return def.provider;
  return /^gemini/i.test(id) ? 'gemini' : 'openai';
}

/**
 * Whether an endpoint is OpenAI's or Google's own API, which have the realtime APIs. Servers that
 * only speak the OpenAI format (llama.cpp, llama-swap, DeepSeek, OpenRouter, …) don't.
 */
export function realtimeEndpoint(e: { type: string; baseUrl: string }): boolean {
  try {
    const host = new URL(e.baseUrl).hostname;
    return (e.type === 'openai' && host === 'api.openai.com') || (e.type === 'gemini' && host === 'generativelanguage.googleapis.com');
  } catch {
    return false;
  }
}

/** Live sessions need the desktop app (the overlay, the host) — wherever the host is available. */
export const liveSupported = () => isDesktop();
