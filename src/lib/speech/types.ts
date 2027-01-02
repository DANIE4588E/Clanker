import type { SpeechModelId } from './models';

/** 16 kHz mono signed 16-bit PCM, the format every engine here expects. */
export const SPEECH_SAMPLE_RATE = 16_000;

export type TranscribeResult = {
  text: string;
  /** Inference time in milliseconds. */
  ms: number;
  /** Audio duration in milliseconds. */
  audioMs: number;
};

export type TranscribeOptions = {
  model: SpeechModelId;
  /** ISO-639-1 code, or 'auto'. */
  language?: string;
  /** Vocabulary hint, used by engines that can bias on it (Whisper). */
  prompt?: string;
  signal?: AbortSignal;
};

/** 16 kHz mono PCM16 samples. Each platform packs them the way its engine takes them. */
export type AudioInput = Int16Array;

/**
 * Recording side. Both platforms expose the same poll-by-sample-offset API, so the slicing and
 * dictation logic in TS runs identically on a phone (Expo module) and on the desktop (host).
 */
export type RecorderPoll = {
  /** Base64 of the PCM16 samples from `since` up to `total`. Empty when nothing is new. */
  pcm: string;
  /** Total samples recorded so far (16 kHz). */
  total: number;
  /** RMS level 0..1 of the latest window, for the meter. */
  level: number;
  recording: boolean;
  error?: string;
};

export type RecorderOptions = {
  /** A voice call rather than dictation: echo-cancelled and with no length limit (Android). */
  call?: boolean;
};

export type Recorder = {
  /** Asks for microphone permission; false when denied. */
  permission(options?: RecorderOptions): Promise<boolean>;
  start(options?: RecorderOptions): Promise<void>;
  poll(since: number): Promise<RecorderPoll>;
  stop(): Promise<void>;
  cancel(): Promise<void>;
};

export type Transcriber = {
  installed(model: SpeechModelId): Promise<boolean>;
  /** Downloads and prepares a model. Resolves when it is ready to transcribe. */
  install(model: SpeechModelId, onProgress: (received: number, total: number) => void): Promise<void>;
  remove(model: SpeechModelId): Promise<void>;
  /** Loads the model ahead of the first slice, so the first words don't wait for it. */
  prepare?(model: SpeechModelId): Promise<void>;
  transcribe(audio: AudioInput, opts: TranscribeOptions): Promise<TranscribeResult>;
};

export type SpeechSlice = {
  /** PCM16 samples of this slice. */
  pcm: Int16Array;
  /** Offset in samples from the start of the recording. */
  start: number;
  /** True for the final slice produced by flush (end of recording). */
  last: boolean;
};
