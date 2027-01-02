import { ClankerSpeech } from '../../../modules/clanker-speech';
import { bytesFromPcm } from '../speech/wav';
import type { Player } from './player';

export type { Player };

/**
 * Android: an AudioTrack on the call audio path (see modules/clanker-speech). There is one native
 * player, so creating another replaces it. Throws where the module has no playback (iOS, old builds).
 */
export function createPlayer(): Player {
  const mod = ClankerSpeech;
  if (!mod?.openPlayer) throw new Error('Voice playback needs the Android app, in a build with voice calls.');
  const token = mod.openPlayer();
  let closed = false;
  return {
    play(pcm, rate) {
      if (!closed && pcm.length) mod.play!(token, bytesFromPcm(pcm), rate);
    },
    interrupt() {
      if (!closed) mod.interrupt!(token);
    },
    close() {
      if (closed) return;
      closed = true;
      mod.closePlayer!(token);
    },
    get playing() {
      return !closed && mod.isPlaying!(token);
    },
  };
}
