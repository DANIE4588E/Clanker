import { isDesktop } from '@/platform/desktop';

import type { ComputerLive } from '@/store/settings';

export type LiveProvider = ComputerLive['provider'];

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
  { id: 'MiniCPM-o-5.5', provider: 'minicpm', name: 'MiniCPM-o 5.5', note: 'ModelBest realtime API with full-duplex audio and function calling.' },
  { id: 'openbmb/MiniCPM-o-5_5', provider: 'vllm', name: 'MiniCPM-o 5.5 (vLLM-Omni)', note: 'Self-hosted vLLM-Omni duplex server. Use the served model name.' },
];

export function defaultLiveModel(provider: LiveProvider) {
  return LIVE_MODELS.find((m) => m.provider === provider)?.id ?? LIVE_MODELS[0].id;
}

export function liveModelDef(id: string): LiveModelDef | undefined {
  return LIVE_MODELS.find((m) => m.id === id);
}

type Target = { type: string; baseUrl: string; models?: string[] };

/** Never route a custom endpoint's credentials to a hosted vendor based on a model name. */
export function realtimeProvider(e: Target): LiveProvider | null {
  try {
    const url = new URL(e.baseUrl);
    if (!['https:', 'http:', 'wss:', 'ws:'].includes(url.protocol)) return null;
    if (e.type === 'gemini' && url.hostname === 'generativelanguage.googleapis.com') return 'gemini';
    if (e.type !== 'openai') return null;
    if (url.hostname === 'api.openai.com') return 'openai';
    if (url.hostname === 'api.modelbest.ai') return 'minicpm';
    return 'vllm';
  } catch {
    return null;
  }
}

export const realtimeEndpoint = (e: Target) => realtimeProvider(e) !== null;
/** Only the computer variant needs a desktop host. */
export const liveSupported = () => isDesktop();
