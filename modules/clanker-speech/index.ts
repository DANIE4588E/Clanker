import { requireOptionalNativeModule } from 'expo';

export type NativeSpeechPoll = {
  /** Base64 PCM16 samples from the requested offset. */
  pcm: string;
  total: number;
  level: number;
  recording: boolean;
  error: string | null;
};

type ClankerSpeechModule = {
  isRecording(): boolean;
  start(): Promise<void>;
  /** The methods from here to isPlaying are missing in builds made before voice calls. */
  startCall?(): Promise<void>;
  /** Opens the (single) PCM player, replacing any earlier one; returns its token. */
  openPlayer?(): number;
  /** Queues little-endian mono PCM16. */
  play?(token: number, data: Uint8Array, rate: number): void;
  interrupt?(token: number): void;
  closePlayer?(token: number): void;
  isPlaying?(token: number): boolean;
  poll(since: number): Promise<NativeSpeechPoll>;
  stop(): Promise<void>;
  cancel(): Promise<void>;
};

/** Null on iOS/web and in builds made before this module was added. */
export const ClankerSpeech = requireOptionalNativeModule<ClankerSpeechModule>('ClankerSpeech');
