/** Voice-call playback. Metro picks player.native.ts on Android; this one is Web Audio. */
import { PcmPlayer } from './pcm';

export type Player = {
  /** Queues mono PCM16 at `rate` Hz after whatever is already playing. */
  play(pcm: Int16Array, rate: number): void;
  /** Drops everything queued (barge-in). */
  interrupt(): void;
  /** Releases the audio output; later calls do nothing. */
  close(): void;
  readonly playing: boolean;
};

export function createPlayer(): Player {
  const player = new PcmPlayer();
  let closed = false;
  return {
    play: (pcm, rate) => {
      if (!closed) player.play(pcm, rate);
    },
    interrupt: () => player.interrupt(),
    close: () => {
      closed = true;
      player.close();
    },
    get playing() {
      return player.playing;
    },
  };
}
