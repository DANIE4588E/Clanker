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
  poll(since: number): Promise<NativeSpeechPoll>;
  stop(): Promise<void>;
  cancel(): Promise<void>;
};

/** Null on iOS/web and in builds made before this module was added. */
export const ClankerSpeech = requireOptionalNativeModule<ClankerSpeechModule>('ClankerSpeech');
