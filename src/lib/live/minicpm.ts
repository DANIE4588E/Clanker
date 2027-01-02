import { base64ToBytes, bytesToBase64, resamplePcm16 } from './pcm';
import type { LiveAdapter, LiveConfig } from './types';

/**
 * ModelBest MiniCPM-o 5.5 full-duplex protocol over WebSocket, in tool calling mode
 * (https://platform.modelbest.ai/docs/api/o5_5). The client sends one input.append per second with
 * exactly 1 s of 16 kHz float32 LE audio (silence when there is nothing to hear), plus exactly one
 * JPEG frame when `video` is on (mode=omni). Replies are text steps and 24 kHz float32 LE audio.
 */

const DEFAULT_URL = 'wss://api.modelbest.ai/v1/realtime';
const HOSTED_HOST = 'api.modelbest.ai';
const DEFAULT_MODEL = 'MiniCPM-o-5.5';
const INPUT_RATE = 16000;
const OUTPUT_RATE = 24000;
/** A long system prompt delays session.created. */
const CONNECT_TIMEOUT_MS = 60_000;
const UNIT_MS = 1000;
const TICK_MS = 100;
/** With no microphone audio for this long (muted, stalled), units are filled with silence. */
const MIC_IDLE_MS = 400;
/** Audio held while units can't be sent (no first frame yet); the oldest is dropped beyond this. */
const MAX_BUFFERED = INPUT_RATE * 2;

/** A base URL (http(s) or ws(s), host, …/v1 or …/realtime) as the realtime WebSocket URL. */
function realtimeUrl(baseUrl: string | undefined, model: string, video: boolean): URL {
  let raw = baseUrl?.trim() || DEFAULT_URL;
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(raw)) {
    raw = `${/^(localhost|127\.|0\.0\.0\.0|\[::1\]|10\.|192\.168\.)/i.test(raw) ? 'ws' : 'wss'}://${raw}`;
  }
  const url = new URL(raw.replace(/^http/i, 'ws'));
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') throw new Error('Unsupported protocol');
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = /\/realtime$/.test(path) ? path : /\/v\d+$/.test(path) ? `${path}/realtime` : `${path}/v1/realtime`;
  url.searchParams.set('model', model);
  url.searchParams.set('mode', video ? 'omni' : 'audio');
  url.hash = '';
  return url;
}

function float32Base64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < pcm.length; i++) view.setFloat32(i * 4, pcm[i] / 32768, true);
  return bytesToBase64(bytes);
}

function pcm16FromFloat32Base64(data: string): Int16Array {
  const bytes = base64ToBytes(data);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Int16Array(bytes.byteLength >> 2);
  for (let i = 0; i < out.length; i++) {
    const v = view.getFloat32(i * 4, true);
    out[i] = Number.isFinite(v) ? Math.max(-32768, Math.min(32767, Math.round(v * 32768))) : 0;
  }
  return out;
}

/** Tool arguments as an object, or null when they are not one. */
function toolArgs(raw: unknown): Record<string, unknown> | null {
  let value = raw ?? {};
  if (typeof value === 'string') {
    try {
      value = value.trim() ? JSON.parse(value) : {};
    } catch {
      return null;
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export class MiniCPMAdapter implements LiveAdapter {
  private ws: WebSocket | null = null;
  private ready = false;
  private closed = false;
  private key: string;
  private video: boolean;
  /** Rejects a connect() that close() interrupts. */
  private abortConnect: ((error: Error) => void) | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  /** 16 kHz samples not yet sent. */
  private buffer = new Int16Array(0);
  private frame = '';
  private unit = 0;
  private lastUnitAt = 0;
  private lastAudioAt = 0;
  /** Every tool_call_id seen, so a repeated notification is not run twice. */
  private seenCalls = new Set<string>();
  /** Calls still owed a result: an unknown or repeated tool_result closes the session. */
  private openCalls = new Set<string>();
  private turnHasText = false;

  constructor(private cfg: LiveConfig) {
    this.key = cfg.apiKey.trim();
    this.video = cfg.video === true;
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      let url: URL;
      try {
        url = realtimeUrl(this.cfg.baseUrl, this.cfg.model || DEFAULT_MODEL, this.video);
      } catch {
        reject(new Error('The MiniCPM base URL is not a valid http(s) or ws(s) address.'));
        return;
      }
      // A local or self-hosted server may need no key; the hosted API always does.
      if (!this.key && url.hostname === HOSTED_HOST) {
        reject(new Error('Add your ModelBest API key to use MiniCPM live.'));
        return;
      }
      // The key travels as a subprotocol, which only allows token characters. Checked here because
      // the WebSocket constructor's own error would quote the key.
      if (this.key && !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(this.key)) {
        reject(new Error('The API key has characters that cannot be sent to MiniCPM. Paste the key alone.'));
        return;
      }
      let ws: WebSocket;
      try {
        // Without a key, offer no subprotocol: browsers fail a handshake whose offer goes unanswered.
        ws = this.key ? new WebSocket(url.toString(), ['map.realtime', `map-api-key.${this.key}`]) : new WebSocket(url.toString());
      } catch (e) {
        reject(new Error(`Could not open the MiniCPM connection: ${this.redact(e instanceof Error ? e.message : String(e))}`));
        return;
      }
      this.ws = ws;
      this.closed = false;

      const fail = (message: string) => {
        this.abortConnect = null;
        this.shutdown();
        reject(new Error(this.redact(message)));
      };
      this.abortConnect = (error) => fail(error.message);
      this.connectTimer = setTimeout(() => fail('MiniCPM did not confirm the session setup. Check the server and model name.'), CONNECT_TIMEOUT_MS);

      ws.onopen = () => this.send(this.sessionInit());
      ws.onerror = () => {
        if (this.closed) return;
        if (!this.ready) fail('Could not connect to MiniCPM. Check the API key, the base URL and the model name.');
        else this.cfg.callbacks.onError('The MiniCPM connection had an error.');
      };
      ws.onclose = (ev) => {
        if (this.closed) return;
        if (!this.ready) fail(`MiniCPM closed the connection before the session started. ${ev.reason || 'Check the API key and model.'}`);
        else this.end(ev.reason || 'The live connection closed.');
      };
      ws.onmessage = (ev) => {
        if (this.closed || typeof ev.data !== 'string') return;
        let event: Record<string, any>;
        try {
          event = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (!event || typeof event !== 'object') return;
        if (event.type === 'error') {
          const code = String(event.error?.code ?? event.code ?? 'error');
          const message = `MiniCPM: ${code}: ${String(event.error?.message ?? event.message ?? 'the server reported an error.')}`;
          if (!this.ready) {
            fail(message);
            return;
          }
          this.cfg.callbacks.onError(this.redact(message));
          this.end(this.redact(message));
        } else if (event.type === 'session.closed') {
          const reason = String(event.reason ?? 'closed');
          const detail = event.message ?? event.diagnostic;
          const message = `MiniCPM ended the session: ${reason}${typeof detail === 'string' && detail ? ` (${detail})` : ''}`;
          if (!this.ready) fail(message);
          else this.end(this.redact(message));
        } else if (event.type === 'session.created') {
          if (this.ready) return;
          this.ready = true;
          this.abortConnect = null;
          if (this.connectTimer) clearTimeout(this.connectTimer);
          this.lastUnitAt = Date.now();
          this.ticker = setInterval(() => this.tick(), TICK_MS);
          resolve();
        } else if (this.ready) {
          this.onEvent(event);
        }
      };
    });
  }

  private redact(text: string) {
    return this.key ? text.split(this.key).join('<redacted>') : text;
  }

  private send(obj: unknown) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    this.ws.send(JSON.stringify(obj));
    return true;
  }

  private sessionInit() {
    const tools = this.cfg.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    return {
      type: 'session.init',
      payload: {
        fc_duplex: true,
        // Screens carry small text: allow the most slices per frame.
        ...(this.video ? { max_slice_nums: 4 } : {}),
        system: { segments: [{ kind: 'text', text: this.cfg.instructions }], ...(tools.length ? { tools } : {}) },
        generate_audio: true,
      },
    };
  }

  appendAudio(pcm: Int16Array, rate: number) {
    if (!this.ready || this.closed || !pcm.length) return;
    const samples = rate === INPUT_RATE ? pcm : resamplePcm16(pcm, rate, INPUT_RATE);
    let joined = new Int16Array(this.buffer.length + samples.length);
    joined.set(this.buffer);
    joined.set(samples, this.buffer.length);
    this.lastAudioAt = Date.now();
    if (this.video && !this.frame && joined.length > MAX_BUFFERED) joined = joined.slice(-MAX_BUFFERED);
    this.buffer = joined;
    while (this.buffer.length >= INPUT_RATE && this.sendUnit()) {
      // Each full second goes out as soon as it is captured.
    }
  }

  /** Keeps the one-unit-a-second cadence when the microphone isn't delivering. */
  private tick() {
    const now = Date.now();
    if (now - this.lastUnitAt < UNIT_MS) return;
    if (this.buffer.length < INPUT_RATE && now - this.lastAudioAt < MIC_IDLE_MS) return;
    this.sendUnit();
  }

  private sendUnit(): boolean {
    // omni needs exactly one frame in every unit, so nothing goes out before the first one.
    if (this.video && !this.frame) return false;
    const pcm = new Int16Array(INPUT_RATE);
    pcm.set(this.buffer.subarray(0, INPUT_RATE));
    const input: Record<string, unknown> = {
      input_id: `unit_${String(this.unit).padStart(6, '0')}`,
      audio_base64: float32Base64(pcm),
    };
    if (this.video) input.video_frames = [this.frame];
    if (!this.send({ type: 'input.append', input })) return false;
    this.buffer = this.buffer.slice(INPUT_RATE);
    this.unit++;
    this.lastUnitAt = Date.now();
    return true;
  }

  /** Kept, not sent: the latest frame goes out with each following unit. */
  appendFrame(jpegBase64: string) {
    if (this.video && jpegBase64) this.frame = jpegBase64.replace(/^data:[^,]*,/, '');
  }

  sendToolResult(callId: string, _name: string, output: string, imageJpeg?: string) {
    if (!this.openCalls.has(callId)) return;
    // A result carries only text; a picture reaches the model as the next frame.
    if (imageJpeg) this.appendFrame(imageJpeg);
    const content = imageJpeg && !this.video ? `${output}\n\n(The screenshot can't be shown: this session is audio only.)` : output;
    if (this.send({ type: 'input.tool_result', tool_call_id: callId, content })) this.openCalls.delete(callId);
  }

  private onEvent(event: Record<string, any>) {
    const cb = this.cfg.callbacks;
    switch (event.type) {
      case 'response.spoken.delta': {
        const text = (Array.isArray(event.steps) ? event.steps : [])
          .map((step: any) => (step?.kind === 'text' && typeof step.text === 'string' ? step.text : ''))
          .join('');
        if (text) {
          this.turnHasText = true;
          cb.onTranscript?.('assistant', text);
        }
        if (typeof event.audio === 'string' && event.audio) {
          let pcm: Int16Array;
          try {
            pcm = pcm16FromFloat32Base64(event.audio);
          } catch {
            break; // Undecodable audio.
          }
          // The player runs at 24 kHz.
          const rate = Number(event.sample_rate) >= 8000 ? Number(event.sample_rate) : OUTPUT_RATE;
          if (pcm.length) cb.onAudioDelta(resamplePcm16(pcm, rate, OUTPUT_RATE), OUTPUT_RATE);
        }
        break;
      }
      case 'response.spoken.end': {
        // full_text repeats the deltas; it is only news when none of them had text.
        if (event.reason === 'turn_eos' && !this.turnHasText && typeof event.full_text === 'string' && event.full_text) {
          cb.onTranscript?.('assistant', event.full_text);
        }
        if (event.reason === 'turn_eos' || event.reason === 'listen') this.turnHasText = false;
        break;
      }
      case 'response.tool_call.done': {
        const id = typeof event.tool_call_id === 'string' ? event.tool_call_id : '';
        if (!id || this.seenCalls.has(id)) break;
        this.seenCalls.add(id);
        // The call failed to parse: the server answers it itself, and a second result is fatal.
        if (event.error) break;
        this.openCalls.add(id);
        const name = String(event.call?.name ?? '');
        const args = toolArgs(event.call?.arguments);
        if (!this.cfg.tools.some((t) => t.name === name)) this.sendToolResult(id, name, `Not done: unknown tool "${name}".`);
        else if (!args) this.sendToolResult(id, name, 'Not done: the arguments are not a JSON object.');
        else cb.onToolCall({ id, name, args });
        break;
      }
      default:
        break; // Thinking, unit receipts and the like.
    }
  }

  /** The server side ended a running session. */
  private end(reason: string) {
    this.shutdown();
    this.cfg.callbacks.onClosed(reason);
  }

  private shutdown() {
    this.closed = true;
    this.ready = false;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    if (this.ticker) clearInterval(this.ticker);
    this.connectTimer = this.ticker = null;
    this.buffer = new Int16Array(0);
    this.frame = '';
    this.openCalls.clear();
    try {
      this.ws?.close();
    } catch {
      // Already closed.
    }
    this.ws = null;
  }

  close() {
    if (this.ready) this.send({ type: 'session.close' });
    const abort = this.abortConnect;
    if (abort) abort(new Error('The live session was closed.'));
    else this.shutdown();
  }
}
