import { Directory, DownloadTask, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { ClankerSpeech } from '../../../modules/clanker-speech';
import { SPEECH_MODELS, modelOfferedOn, type SpeechModelId } from './models';
import { bytesFromPcm, samplesMs } from './wav';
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

type AnyContext = { transcribeData: (pcm: ArrayBuffer, opts?: Record<string, unknown>) => unknown; release?: () => Promise<void> };
/** The model in memory, or on its way there: a slice that arrives mid-load waits for the same load. */
let loaded: { model: SpeechModelId; ctx: Promise<AnyContext> } | null = null;

function contextFor(model: SpeechModelId): Promise<AnyContext> {
  if (loaded?.model === model) return loaded.ctx;
  const previous = loaded;
  const entry = { model, ctx: loadContext(model, previous?.ctx) };
  loaded = entry;
  // A failed load is forgotten, so the next slice tries again.
  entry.ctx.catch(() => {
    if (loaded === entry) loaded = null;
  });
  return entry.ctx;
}

async function releaseContext(ctx: Promise<AnyContext>) {
  try {
    await (await ctx).release?.();
  } catch {
    // It never loaded, or a failed release: neither should stop what comes next.
  }
}

async function loadContext(model: SpeechModelId, previous?: Promise<AnyContext>): Promise<AnyContext> {
  // One model in memory at a time.
  if (previous) await releaseContext(previous);
  const file = modelFile(model);
  if (!file.exists) throw new Error("The speech model isn't downloaded yet. Download it in Settings → Voice.");
  const w = await whisper();
  const def = SPEECH_MODELS[model];
  return (def.engine === 'parakeet'
    ? await w.initParakeet({ filePath: file.uri, useGpu: true })
    : await w.initWhisper({ filePath: file.uri })) as unknown as AnyContext;
}

/** whisper.rn returns either a promise or `{ stop, promise }`; both resolve to `{ result }`. */
async function runTranscribe(ctx: AnyContext, pcm: ArrayBuffer, opts: Record<string, unknown>): Promise<string> {
  const out = ctx.transcribeData(pcm, opts);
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
        const { ctx } = loaded;
        loaded = null;
        await releaseContext(ctx);
      }
      if (!modelOfferedOn(model, 'phone')) return;
      const file = modelFile(model);
      if (file.exists) file.delete();
    },
    async prepare(model) {
      await contextFor(model);
    },
    async transcribe(audio, opts: TranscribeOptions): Promise<TranscribeResult> {
      const def = SPEECH_MODELS[opts.model];
      const ctx = await contextFor(opts.model);
      const started = Date.now();
      const params: Record<string, unknown> =
        def.engine === 'parakeet'
          ? { maxThreads: 4 }
          : {
              language: opts.language && opts.language !== 'auto' ? opts.language : undefined,
              prompt: opts.prompt || undefined,
            };
      // Straight from memory: no WAV file or base64 on the JS thread.
      const text = await runTranscribe(ctx, bytesFromPcm(audio).buffer as ArrayBuffer, params);
      return { text, ms: Date.now() - started, audioMs: samplesMs(audio.length) };
    },
  };
}
