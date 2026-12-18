import type { SpeechSlice } from './types';

/** RMS level of PCM16 samples, 0..1 (1 is full scale). */
export function rmsLevel(pcm: Int16Array, start = 0, end = pcm.length): number {
  const n = Math.max(0, end - start);
  if (!n) return 0;
  let sum = 0;
  for (let i = start; i < end; i++) {
    const v = pcm[i] / 32768;
    sum += v * v;
  }
  return Math.min(1, Math.sqrt(sum / n));
}

export type SlicerOptions = {
  sampleRate?: number;
  /** Do not cut a slice before it holds this much audio. */
  minSliceMs?: number;
  /** Cut anyway at this length, so a long monologue still produces text while speaking. */
  maxSliceMs?: number;
  /** Quiet time after speech that ends a slice. */
  silenceMs?: number;
  /** RMS below this counts as silence. */
  threshold?: number;
  /** Analysis window. */
  frameMs?: number;
  /** Audio kept after the last voiced frame so word tails are not clipped. */
  padMs?: number;
};

/**
 * Splits a continuous 16 kHz recording into sentence-sized slices on pauses, without a VAD model.
 * Energy-based and pure: push PCM as it arrives, get finished slices back; flush at the end.
 */
export class Slicer {
  private readonly rate: number;
  private readonly minSamples: number;
  private readonly maxSamples: number;
  private readonly silenceSamples: number;
  private readonly threshold: number;
  private readonly frameSamples: number;
  private readonly padSamples: number;

  private buf: Int16Array = new Int16Array(0);
  /** Absolute sample index of buf[0]. */
  private start = 0;
  /** Absolute samples pushed so far. */
  private total = 0;
  /** Offset within buf past the last voiced frame. */
  private lastVoice = 0;
  /** Offset within buf up to which whole frames have been analysed. */
  private analysed = 0;
  private voiced = false;
  private emitted = 0;

  constructor(opts: SlicerOptions = {}) {
    this.rate = opts.sampleRate ?? 16_000;
    const ms = (n: number) => Math.round((n / 1000) * this.rate);
    this.minSamples = ms(opts.minSliceMs ?? 3000);
    this.maxSamples = ms(opts.maxSliceMs ?? 20_000);
    this.silenceSamples = ms(opts.silenceMs ?? 650);
    this.threshold = opts.threshold ?? 0.012;
    this.frameSamples = ms(opts.frameMs ?? 50);
    this.padSamples = ms(opts.padMs ?? 220);
  }

  get sampleCount() {
    return this.total;
  }

  get slicesEmitted() {
    return this.emitted;
  }

  push(pcm: Int16Array): SpeechSlice[] {
    if (!pcm.length) return [];
    const next = new Int16Array(this.buf.length + pcm.length);
    next.set(this.buf, 0);
    next.set(pcm, this.buf.length);
    this.buf = next;
    this.total += pcm.length;

    // Analyse new whole frames; each frame is looked at once. Cuts are decided inside the loop,
    // so a pause that arrives within one big chunk is still honoured.
    const out: SpeechSlice[] = [];
    let cutAt = -1;
    while (this.analysed + this.frameSamples <= this.buf.length) {
      const end = this.analysed + this.frameSamples;
      if (rmsLevel(this.buf, this.analysed, end) >= this.threshold) {
        this.voiced = true;
        this.lastVoice = end;
      }
      this.analysed = end;
      if (this.voiced) {
        if (end >= this.maxSamples) {
          cutAt = Math.min(this.buf.length, Math.max(this.minSamples, this.lastVoice + this.padSamples));
          break;
        }
        if (this.buf.length >= this.minSamples && this.analysed - this.lastVoice >= this.silenceSamples) {
          cutAt = Math.min(this.analysed, this.lastVoice + this.padSamples);
          break;
        }
      }
    }
    if (cutAt > 0) out.push(this.take(cutAt, false));
    else if (!this.voiced && this.buf.length >= this.maxSamples) out.push(this.take(this.buf.length, false));
    return out;
  }

  /** Ends the recording: the remaining audio as the last slice, or null when there is nothing to transcribe. */
  flush(): SpeechSlice | null {
    const hasSpeech = this.voiced || rmsLevel(this.buf) >= this.threshold;
    if (!hasSpeech || this.buf.length < Math.round((this.rate * 120) / 1000)) {
      this.reset();
      return null;
    }
    return this.take(this.buf.length, true);
  }

  reset() {
    this.start = this.total;
    this.buf = new Int16Array(0);
    this.lastVoice = 0;
    this.analysed = 0;
    this.voiced = false;
  }

  private take(cut: number, last: boolean): SpeechSlice {
    const pcm = this.buf.slice(0, cut);
    const start = this.start;
    const rest = this.buf.slice(cut);
    this.start += cut;
    this.buf = rest;
    this.lastVoice = 0;
    this.analysed = 0;
    this.voiced = false;
    this.emitted++;
    return { pcm, start, last };
  }
}
