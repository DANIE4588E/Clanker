/**
 * On-device speech models. Everything here is pure data and arithmetic so the settings screens,
 * the download code and the engines agree on ids, sizes and URLs.
 *
 * Parakeet TDT 0.6B v3 is the default: best English accuracy of the small open models (6.32 avg
 * WER on the Open ASR leaderboard) and about 20x real time on a desktop CPU. Whisper large-v3-turbo
 * is the multilingual option (99 languages), larger and slower. Nemotron Labs Unified ASR 0.6B
 * (NVIDIA) covers 25 European languages, can detect which one you speak, and runs on the desktop
 * only: whisper.rn on the phone can't load it.
 */

export type SpeechModelId = 'parakeet-tdt-0.6b-v3' | 'nemotron-labs-unified-asr-0.6b' | 'whisper-large-v3-turbo';

export type SpeechModelDef = {
  id: SpeechModelId;
  name: string;
  engine: 'parakeet' | 'nemotron' | 'whisper';
  /** Human description of the languages it handles. */
  languages: string;
  /** BCP-47 hint for the engine, or 'auto' when the model detects it. */
  language: string;
  note: string;
  /** Approximate size on each platform, for storage checks before the download reports exact bytes. */
  bytes: { phone?: number; desktop: number };
  /** Display quantisation. */
  quant: { phone?: string; desktop: string };
  /** Phone: one GGUF file. Absent when the phone's engine can't run the model. */
  phone?: { url: string; file: string };
  /** Desktop: files under the host's speech model folder (Hugging Face repo + file names). */
  desktop: { repo: string; files: { path: string; size: number }[] };
};

export const SPEECH_MODELS: Record<SpeechModelId, SpeechModelDef> = {
  'parakeet-tdt-0.6b-v3': {
    id: 'parakeet-tdt-0.6b-v3',
    name: 'Parakeet TDT 0.6B v3',
    engine: 'parakeet',
    languages: 'English and 24 European languages',
    language: 'en',
    note: 'Fastest and most accurate for English, with punctuation and paragraphs. Runs several times faster than you speak.',
    bytes: { phone: 356 * 1024 * 1024, desktop: 640 * 1024 * 1024 },
    quant: { phone: 'Q4_0', desktop: 'INT8' },
    phone: {
      url: 'https://huggingface.co/ggml-org/parakeet-GGUF/resolve/main/ggml-parakeet-tdt-0.6b-v3-q4_0.bin',
      file: 'ggml-parakeet-tdt-0.6b-v3-q4_0.bin',
    },
    desktop: {
      repo: 'istupakov/parakeet-tdt-0.6b-v3-onnx',
      files: [
        { path: 'encoder-model.int8.onnx', size: 620 * 1024 * 1024 },
        { path: 'decoder_joint-model.int8.onnx', size: 14 * 1024 * 1024 },
        { path: 'nemo128.onnx', size: 1 * 1024 * 1024 },
        { path: 'vocab.txt', size: 96 * 1024 },
      ],
    },
  },
  'nemotron-labs-unified-asr-0.6b': {
    id: 'nemotron-labs-unified-asr-0.6b',
    name: 'Nemotron Labs Unified 0.6B',
    engine: 'nemotron',
    languages: 'English and 24 European languages',
    language: 'auto',
    note: "NVIDIA's newer Parakeet-family model, with punctuation and capitals. Smaller than Parakeet v3 and detects which of its languages you speak. On this computer only.",
    bytes: { desktop: 370 * 1024 * 1024 },
    quant: { desktop: 'Q4' },
    desktop: {
      repo: 'onashia/nemotron-labs-unified-asr-0.6b-webgpu',
      files: [
        { path: 'encoder-model.q4.onnx', size: 374_187_608 },
        { path: 'decoder_joint-model.int8.onnx', size: 12_938_242 },
        { path: 'preprocessor.onnx', size: 136_430 },
        { path: 'vocab.txt', size: 42_928 },
      ],
    },
  },
  'whisper-large-v3-turbo': {
    id: 'whisper-large-v3-turbo',
    name: 'Whisper large-v3-turbo',
    engine: 'whisper',
    languages: '99 languages',
    language: 'auto',
    note: 'Wider language coverage and accepts a vocabulary hint, but about 4 times slower than Parakeet.',
    bytes: { phone: 574 * 1024 * 1024, desktop: 574 * 1024 * 1024 },
    quant: { phone: 'Q5_0', desktop: 'Q5_0' },
    phone: {
      url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin',
      file: 'ggml-large-v3-turbo-q5_0.bin',
    },
    desktop: {
      repo: 'ggerganov/whisper.cpp',
      files: [{ path: 'ggml-large-v3-turbo-q5_0.bin', size: 574 * 1024 * 1024 }],
    },
  },
};

export const SPEECH_MODEL_IDS = Object.keys(SPEECH_MODELS) as SpeechModelId[];

export const isSpeechModelId = (value: unknown): value is SpeechModelId =>
  typeof value === 'string' && (SPEECH_MODEL_IDS as string[]).includes(value);

export const DEFAULT_SPEECH_MODEL: SpeechModelId = 'parakeet-tdt-0.6b-v3';

/** Languages offered in Settings → Voice besides "Auto". Codes match the engines' ISO-639-1 hint. */
export const SPEECH_LANGUAGES: { code: string; label: string }[] = [
  { code: 'auto', label: 'Auto' },
  { code: 'en', label: 'English' },
  { code: 'zh', label: 'Chinese' },
  { code: 'ms', label: 'Malay' },
  { code: 'ta', label: 'Tamil' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'es', label: 'Spanish' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
];

/** Nemotron Labs Unified: the languages its encoder takes as a prompt. */
const NEMOTRON_LANGUAGES = ['en', 'es', 'fr', 'de', 'ru', 'pt', 'it', 'nl', 'pl', 'uk', 'ro', 'el', 'cs', 'hu', 'sv', 'da', 'fi', 'sk', 'hr', 'bg', 'lt', 'et', 'lv', 'sl', 'mt'];

/** Whether a model handles a language code from the list above (Whisper handles all of them). */
export function modelHandlesLanguage(model: SpeechModelId, language: string) {
  if (language === 'auto') return true;
  const engine = SPEECH_MODELS[model].engine;
  if (engine === 'whisper') return language !== 'auto';
  if (engine === 'nemotron') return NEMOTRON_LANGUAGES.includes(language);
  // Parakeet v3: English plus 24 European languages.
  return ['en', 'fr', 'de', 'es', 'it', 'pt', 'nl', 'pl', 'ru', 'sv', 'da', 'fi', 'no', 'cs', 'sk', 'uk', 'hu', 'ro', 'bg', 'el', 'hr', 'lt', 'lv', 'sl'].includes(language);
}

/** The model to use for a language when the chosen one doesn't cover it. */
export function modelForLanguage(chosen: SpeechModelId, language: string): SpeechModelId {
  return modelHandlesLanguage(chosen, language) ? chosen : 'whisper-large-v3-turbo';
}

/**
 * Whether a platform's engine can run this model. The phone ships whisper.rn (Whisper and
 * Parakeet); the desktop host builds only ONNX engines (Parakeet, Nemotron), because Whisper there
 * needs libclang to compile whisper.cpp.
 */
export function modelOfferedOn(model: SpeechModelId, platform: 'phone' | 'desktop') {
  const def = SPEECH_MODELS[model];
  if (platform === 'phone') return !!def.phone;
  return def.engine !== 'whisper';
}

export function formatSpeechBytes(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}
