import { hostDeleteSpeechModel, hostInstallSpeechModel, hostSpeechAvailable, hostSpeechStatus, hostTranscribe } from './host';
import type { SpeechModelId } from './models';
import type { Transcriber, TranscribeOptions, TranscribeResult } from './types';
import { wavBase64 } from './wav';

/** Desktop (web build): transcription runs in the Rust host with local ONNX models. */

export const transcriberSupported = hostSpeechAvailable();

const POLL_MS = 300;

export function getTranscriber(): Transcriber | null {
  if (!hostSpeechAvailable()) return null;
  return {
    async installed(model: SpeechModelId) {
      try {
        const status = await hostSpeechStatus();
        return !!status.models.find((m) => m.id === model)?.installed;
      } catch {
        return false;
      }
    },
    async install(model, onProgress) {
      await hostInstallSpeechModel(model);
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        const status = await hostSpeechStatus();
        const entry = status.models.find((m) => m.id === model);
        if (!entry) throw new Error('The speech model disappeared from the host.');
        if (entry.download) {
          onProgress(entry.download.received, entry.download.total);
          if (entry.download.status === 'error') throw new Error(entry.download.error ?? 'The download failed.');
        }
        if (entry.installed) {
          onProgress(entry.sizeBytes, entry.sizeBytes);
          return;
        }
      }
    },
    async remove(model) {
      await hostDeleteSpeechModel(model);
    },
    async transcribe(audio, opts: TranscribeOptions): Promise<TranscribeResult> {
      const language = opts.language && opts.language !== 'auto' ? opts.language : undefined;
      return hostTranscribe(wavBase64(audio), opts.model, language, opts.prompt);
    },
  };
}
