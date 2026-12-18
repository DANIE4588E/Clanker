import { PermissionsAndroid, Platform } from 'react-native';
import { ClankerSpeech } from '../../../modules/clanker-speech';
import type { Recorder } from './types';

/** Android build with the ClankerSpeech module (see modules/clanker-speech). */
export const recorderSupported = Platform.OS === 'android' && !!ClankerSpeech;

export function getRecorder(): Recorder | null {
  if (!ClankerSpeech) return null;
  const mod = ClankerSpeech;
  return {
    async permission() {
      if (Platform.OS !== 'android') return false;
      const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO, {
        title: 'Microphone for dictation',
        message: 'Clanker records your voice to turn it into text. The audio stays on this phone.',
        buttonPositive: 'Allow',
        buttonNegative: 'Not now',
      });
      return result === PermissionsAndroid.RESULTS.GRANTED;
    },
    start: () => mod.start(),
    poll: async (since) => {
      const r = await mod.poll(since);
      return { pcm: r.pcm, total: r.total, level: r.level, recording: r.recording, error: r.error ?? undefined };
    },
    stop: () => mod.stop(),
    cancel: () => mod.cancel(),
  };
}
