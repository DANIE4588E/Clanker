import { isDesktop, localJson } from '@/platform/desktop';
import type { Recorder, RecorderPoll } from './types';

/** The desktop app's host records through cpal; plain web has no recorder. */
export const recorderSupported = isDesktop();

export function getRecorder(): Recorder | null {
  if (!isDesktop()) return null;
  return {
    permission: async () => true,
    start: async () => {
      await localJson('/local/speech/record/start');
    },
    poll: (since) => localJson<RecorderPoll>('/local/speech/record/poll', { since }),
    stop: async () => {
      await localJson('/local/speech/record/stop');
    },
    cancel: async () => {
      await localJson('/local/speech/record/cancel');
    },
  };
}
