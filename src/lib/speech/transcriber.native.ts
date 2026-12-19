import { Directory, DownloadTask, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { ClankerSpeech } from '../../../modules/clanker-speech';
import { SPEECH_MODELS, modelOfferedOn, type SpeechModelId } from './models';
import { bytesFromBase64, wavDurationMs } from './wav';
import type { Transcriber, TranscribeOptions, TranscribeResult } from './types';

/**
 * Phone: on-device transcription with whisper.rn (whisper.cpp), which runs both Parakeet TDT v3
 * and Whisper GGUF models. Models download from Hugging Face into the app's documents folder.
 */

export const transcriberSupported = Platform.OS === 'android' && !!ClankerSpeech;

const speechDir = () => new Directory(Paths.document, 'speech-models');

/** The phone build of a model, or an error for one only the desktop runs. */
function phoneBuild(id: SpeechModelId) {
  const build = SPEECH_MODELS[id].phone;
  if (!build) throw new Error(`${SPEECH_MODELS[id].name} isn't available on this phone.`);
  return build;
}

const modelFile = (id: SpeechModelId) => new File(speechDir(), phoneBuild(id).file);

type W = typeof import('whisper.rn');
let lib: W | null = null;
async function whisper() {
  if (!lib) lib = await import('whisper.rn');
  return lib;
}

type AnyContext = { transcribe: (file: string, opts?: Record<string, unknown>) => unknown; release?: () => Promise<void> };
let loaded: { model: SpeechModelId; ctx: AnyContext } | null = null;

async function contextFor(model: SpeechModelId): Promise<AnyContext> {
  if (loaded?.model === model) return loaded.ctx;
  if (loaded) {
    try {
      await loaded.ctx.release?.();
    } catch {
      // A failed release shouldn't stop loading the next model.
    }
    loaded = null;
  }
  const file = modelFile(model);
  if (!file.exists) throw new Error("The speech model isn't downloaded yet. Download it in Settings → Voice.");
  const w = await whisper();
  const def = SPEECH_MODELS[model];
  const ctx = (def.engine === 'parakeet'
    ? await w.initParakeet({ filePath: file.uri, useGpu: true })
    : await w.initWhisper({ filePath: file.uri })) as unknown as AnyContext;
  loaded = { model, ctx };
  return ctx;
}

/** whisper.rn returns either a promise or `{ stop, promise }`; both resolve to `{ result }`. */
async function runTranscribe(ctx: AnyContext, file: string, opts: Record<string, unknown>): Promise<string> {
  const out = ctx.transcribe(file, opts);
  const resolved = out && typeof out === 'object' && 'promise' in (out as Record<string, unknown>) ? await (out as { promise: Promise<unknown> }).promise : await out;
  const result = (resolved as { result?: string } | null)?.result ?? '';
  return String(result).trim();
}

export function getTranscriber(): Transcriber | null {
  if (!transcriberSupported) return null;
  return {
    async installed(model) {
      return modelOfferedOn(model, 'phone') && modelFile(model).exists;
    },
    async install(model, onProgress) {
      const build = phoneBuild(model);
      const expected = SPEECH_MODELS[model].bytes.phone ?? 0;
      const dir = speechDir();
      if (!dir.exists) dir.create({ intermediates: true });
      const final = modelFile(model);
      if (final.exists) {
        onProgress(final.size, Math.max(final.size, expected));
        return;
      }
      const part = new File(dir, `${build.file}.part`);
      if (part.exists) part.delete();
      let last = 0;
      const task = new DownloadTask(build.url, part, {
        onProgress: ({ bytesWritten }) => {
          const now = Date.now();
          if (now - last < 250) return;
          last = now;
          onProgress(bytesWritten, expected);
        },
      });
      const result = await task.downloadAsync();
      if (!result) throw new Error('The download stopped.');
      const got = new File(part.uri);
      if (!got.exists || got.size < 1024 * 1024) {
        try {
          got.delete();
        } catch {}
        throw new Error('The model download failed. Check your connection and try again.');
      }
      if (final.exists) final.delete();
      got.rename(build.file);
      onProgress(final.size, Math.max(final.size, expected));
    },
    async remove(model) {
      if (loaded?.model === model) {
        try {
          await loaded.ctx.release?.();
        } catch {}
        loaded = null;
      }
      if (!modelOfferedOn(model, 'phone')) return;
      const file = modelFile(model);
      if (file.exists) file.delete();
    },
    async transcribe(audio, opts: TranscribeOptions): Promise<TranscribeResult> {
      const def = SPEECH_MODELS[opts.model];
      const started = Date.now();
      const ctx = await contextFor(opts.model);
      if (!Paths.cache.exists) Paths.cache.create({ intermediates: true });
      const file = new File(Paths.cache, `speech-${Date.now()}.wav`);
      file.write(bytesFromBase64(audio));
      try {
        const params: Record<string, unknown> =
          def.engine === 'parakeet'
            ? { maxThreads: 4 }
            : {
                language: opts.language && opts.language !== 'auto' ? opts.language : undefined,
                prompt: opts.prompt || undefined,
              };
        const text = await runTranscribe(ctx, file.uri, params);
        return { text, ms: Date.now() - started, audioMs: wavDurationMs(audio) };
      } finally {
        try {
          file.delete();
        } catch {}
      }
    },
  };
}
