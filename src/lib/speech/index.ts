// Metro picks *.native.ts on Android/iOS and the plain file on web (desktop host).
import { getRecorder, recorderSupported } from './recorder';
import { getTranscriber, transcriberSupported } from './transcriber';
import type { Recorder, Transcriber } from './types';

export * from './models';
export * from './types';
export * from './vad';
export * from './wav';
export * from './text';

export { getRecorder, getTranscriber };

/** Whether this build can dictate at all (microphone capture plus a local speech engine). */
export const speechOffered = () => recorderSupported && transcriberSupported;

export type SpeechRuntime = { recorder: Recorder; transcriber: Transcriber };

/** The recorder and transcriber for this platform, or null when dictation isn't available here. */
export function speechRuntime(): SpeechRuntime | null {
  if (!speechOffered()) return null;
  const recorder = getRecorder();
  const transcriber = getTranscriber();
  return recorder && transcriber ? { recorder, transcriber } : null;
}
