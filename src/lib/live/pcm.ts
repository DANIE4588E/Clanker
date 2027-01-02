/** Share the recorder's codec; Hermes needn't have browser atob/btoa. */
export { base64FromBytes as bytesToBase64, bytesFromBase64 as base64ToBytes, pcmFromBytes as pcm16FromBytes } from '../speech/wav';

export function bytesFromPcm16(pcm: Int16Array): Uint8Array {
  const out = new Uint8Array(pcm.length * 2);
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i];
    out[i * 2] = v & 0xff;
    out[i * 2 + 1] = (v >> 8) & 0xff;
  }
  return out;
}

/** Linear-interpolation resample of mono PCM16, e.g. 16 kHz microphone audio to 24 kHz. */
export function resamplePcm16(pcm: Int16Array, from: number, to: number): Int16Array {
  if (from === to || pcm.length === 0) return pcm;
  const ratio = from / to;
  const n = Math.floor(pcm.length / ratio);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = pcm[idx];
    const b = idx + 1 < pcm.length ? pcm[idx + 1] : a;
    out[i] = Math.round(a + (b - a) * frac);
  }
  return out;
}

type AudioContextCtor = typeof AudioContext;

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/** Plays streamed mono PCM16 chunks back to back, and can cut them off on barge-in. */
export class PcmPlayer {
  private ctx: AudioContext | null = null;
  private nextTime = 0;
  private sources = new Set<AudioBufferSourceNode>();

  constructor(private rate = 24000) {}

  private ensure(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const Ctor = audioContextCtor();
    if (!Ctor) return null;
    this.ctx = new Ctor();
    return this.ctx;
  }

  play(pcm: Int16Array, rate = this.rate) {
    if (!pcm.length) return;
    const ctx = this.ensure();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const buffer = ctx.createBuffer(1, pcm.length, rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) data[i] = pcm[i] / 32768;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    const at = Math.max(ctx.currentTime + 0.03, this.nextTime);
    source.start(at);
    this.nextTime = at + buffer.duration;
    this.sources.add(source);
    source.onended = () => this.sources.delete(source);
  }

  /** Whether queued speech is still playing. */
  get playing() {
    return !!this.ctx && this.sources.size > 0 && this.nextTime > this.ctx.currentTime;
  }

  /** Stops everything queued (the user started talking over the model). */
  interrupt() {
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        // Already finished.
      }
    }
    this.sources.clear();
    this.nextTime = 0;
  }

  close() {
    this.interrupt();
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx) void ctx.close().catch(() => {});
  }
}
