import { PermissionsAndroid, Platform } from 'react-native';
import { ClankerSpeech } from '../../../modules/clanker-speech';
import type { Recorder } from './types';

/** Android build with the ClankerSpeech module (see modules/clanker-speech). */
export const recorderSupported = Platform.OS === 'android' && !!ClankerSpeech;

export function getRecorder(): Recorder | null {
  if (!ClankerSpeech) return null;
  const mod = ClankerSpeech;
  return {
    async permission(options) {
      if (Platform.OS !== 'android') return false;
      const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO, {
        title: options?.call ? 'Microphone for voice calls' : 'Microphone for dictation',
        message: options?.call
          ? 'Clanker sends your voice to the model you are calling.'
          : 'Clanker records your voice to turn it into text. The audio stays on this phone.',
        buttonPositive: 'Allow',
        buttonNegative: 'Not now',
      });
      return result === PermissionsAndroid.RESULTS.GRANTED;
    },
    start: async (options) => {
      if (!options?.call) return mod.start();
      if (!mod.startCall) throw new Error('Voice calls need a newer build of the app.');
      await mod.startCall();
    },
    poll: async (since) => {
      const r = await mod.poll(since);
      return { pcm: r.pcm, total: r.total, level: r.level, recording: r.recording, error: r.error ?? undefined };
    },
    stop: () => mod.stop(),
    cancel: () => mod.cancel(),
  };
}
