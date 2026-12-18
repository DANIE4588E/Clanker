import { isDesktop, localJson } from '@/platform/desktop';
import type { SpeechModelId } from './models';

/** Host speech endpoints (desktop/host/src/speech.rs), reached over the local API. */

export type HostSpeechModel = {
  id: string;
  installed: boolean;
  sizeBytes: number;
  download?: { status: string; received: number; total: number; error?: string | null };
};

export type HostSpeechStatus = { supported: boolean; recording: boolean; models: HostSpeechModel[] };

export type HostTranscribeResult = { text: string; ms: number; audioMs: number };

export const hostSpeechAvailable = () => isDesktop();

export const hostSpeechStatus = () => localJson<HostSpeechStatus>('/local/speech/status', undefined, 'GET');

export const hostInstallSpeechModel = (id: SpeechModelId) => localJson<{ ok: true }>('/local/speech/models/install', { id });

export const hostDeleteSpeechModel = (id: SpeechModelId) => localJson<{ ok: true }>('/local/speech/models/delete', { id });

export const hostTranscribe = (wav: string, model: SpeechModelId, language?: string, prompt?: string) =>
  localJson<HostTranscribeResult>('/local/speech/transcribe', { wav, model, language, prompt });
