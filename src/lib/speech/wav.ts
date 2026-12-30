/** Base64 and WAV helpers for 16 kHz mono PCM16 audio. Pure; no Node or native APIs. */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** Character code to 6-bit value: this runs on every microphone poll, so no string searches. */
const B64_VALUE = new Uint8Array(128);
for (let i = 0; i < B64.length; i++) B64_VALUE[B64.charCodeAt(i)] = i;

export function base64FromBytes(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >> 6)] : '=';
    out += i + 2 < bytes.length ? B64[c & 63] : '=';
  }
  return out;
}

export function bytesFromBase64(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/=]/g, '');
  const len = clean.length;
  let pad = 0;
  if (clean.endsWith('==')) pad = 2;
  else if (clean.endsWith('=')) pad = 1;
  const out = new Uint8Array((len / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < len; i += 4) {
    const n =
      // '=' maps to 0 in the table.
      (B64_VALUE[clean.charCodeAt(i)] << 18) |
      (B64_VALUE[clean.charCodeAt(i + 1)] << 12) |
      (B64_VALUE[clean.charCodeAt(i + 2)] << 6) |
      B64_VALUE[clean.charCodeAt(i + 3)];
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/** PCM16 samples (little-endian bytes) to Int16Array. */
export function pcmFromBytes(bytes: Uint8Array): Int16Array {
  const n = Math.floor(bytes.length / 2);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const v = bytes[2 * i] | (bytes[2 * i + 1] << 8);
    out[i] = v >= 0x8000 ? v - 0x10000 : v;
  }
  return out;
}

export function pcmFromBase64(text: string): Int16Array {
  return text ? pcmFromBytes(bytesFromBase64(text)) : new Int16Array(0);
}

/** Little-endian bytes of PCM16 samples. */
export function bytesFromPcm(pcm: Int16Array, start = 0, end = pcm.length): Uint8Array {
  const n = Math.max(0, end - start);
  const out = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) {
    const v = pcm[start + i] & 0xffff;
    out[2 * i] = v & 255;
    out[2 * i + 1] = v >> 8;
  }
  return out;
}

/** A 44-byte RIFF/WAVE header followed by the PCM16 samples. */
export function wavBytes(pcm: Int16Array, sampleRate = 16_000): Uint8Array {
  const data = pcm.length * 2;
  const out = new Uint8Array(44 + data);
  const view = new DataView(out.buffer);
  const write = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) out[at + i] = text.charCodeAt(i);
  };
  write(0, 'RIFF');
  view.setUint32(4, 36 + data, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, data, true);
  out.set(bytesFromPcm(pcm), 44);
  return out;
}

export function wavBase64(pcm: Int16Array, sampleRate = 16_000): string {
  return base64FromBytes(wavBytes(pcm, sampleRate));
}

/** Duration in ms of a 16 kHz mono PCM16 WAV (44-byte header + data). */
export function wavDurationMs(base64: string): number {
  const bytes = bytesFromBase64(base64);
  let dataBytes = Math.max(0, bytes.length - 44);
  if (bytes.length >= 44 && bytes[0] === 0x52 && bytes[1] === 0x49) {
    const size = (bytes[40] | (bytes[41] << 8) | (bytes[42] << 16) | (bytes[43] << 24)) >>> 0;
    if (size > 0 && size <= bytes.length - 44) dataBytes = size;
  }
  return Math.round((dataBytes / 2 / 16_000) * 1000);
}

export const samplesMs = (samples: number, sampleRate = 16_000) => Math.round((samples / sampleRate) * 1000);
export const msSamples = (ms: number, sampleRate = 16_000) => Math.round((ms / 1000) * sampleRate);
