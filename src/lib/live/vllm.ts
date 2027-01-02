import { base64ToBytes, bytesFromPcm16, bytesToBase64, pcm16FromBytes, resamplePcm16 } from './pcm';
import { parseJsonArgs, type LiveAdapter, type LiveConfig } from './types';

/**
 * Self-hosted MiniCPM-o 5.5 on vLLM-Omni's native duplex endpoint, `/v1/realtime?duplex=1`
 * (https://github.com/vllm-project/vllm-omni/blob/main/docs/serving/realtime_duplex_api.md).
 * It borrows OpenAI Realtime's event names but not its turn-taking: the model decides every second
 * whether to listen or speak, so nothing here commits input or asks for a response.
 *
 * - Input is 16 kHz PCM16 in one-second model units (a tool session takes no more per append);
 *   a screen frame rides on the unit it belongs to.
 * - Output is 24 kHz PCM16. We don't send playback acks, so history is committed on done.
 * - Tool results are read with the next unit, with no `response.create`.
 * - No API key is sent: a browser WebSocket can't set the Authorization header vLLM wants.
 */

const DEFAULT_BASE_URL = 'http://127.0.0.1:8099/v1';
const INPUT_RATE = 16000;
const OUTPUT_RATE = 24000;
const UNIT_SAMPLES = INPUT_RATE;
/** First sessions can be slow while the server warms up. */
const CONNECT_TIMEOUT_MS = 60_000;
/** With no microphone audio for this long (muted), silence keeps the model's clock moving. */
const AUDIO_STALL_MS = 1500;
/** Long listings would fill the session's context, which can't slide on this model. */
const MAX_TOOL_OUTPUT = 6000;

/** The websocket URL for an `http(s)://` or `ws(s)://` base, with or without `/v1`. */
function duplexUrl(baseUrl: string | undefined) {
  const raw = baseUrl?.trim() || DEFAULT_BASE_URL;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  const [address, query = ''] = withScheme.split('#')[0].split('?');
  const match = /^(https?|wss?):\/\/([^/]+)(\/.*)?$/i.exec(address);
  if (!match) throw new Error(`Not a usable server address: ${raw}`);
  const [, scheme, host, path = ''] = match;
  const root = path.replace(/\/+$/, '').replace(/\/(realtime|duplex)$/, '');
  // `model` in the URL would open a default session before ours is configured.
  const params = query.split('&').filter((p) => p && !/^(duplex|model|autostart)(=|$)/.test(p));
  const secure = /^(https|wss)$/i.test(scheme) ? 's' : '';
  return `ws${secure}://${host}${/\/v1$/.test(root) ? root : `${root}/v1`}/realtime?${['duplex=1', ...params].join('&')}`;
}

export class VllmDuplexAdapter implements LiveAdapter {
  private ws: WebSocket | null = null;
  private ready = false;
  private closed = false;
  private readonly video: boolean;
  private readonly baseUrl: string | undefined;
  private unit = new Int16Array(UNIT_SAMPLES);
  private filled = 0;
  private frame: string | null = null;
  private lastAudioAt = 0;
  private stallTimer: ReturnType<typeof setInterval> | null = null;
  /** Function names by call id, from the output item that precedes the arguments. */
  private names = new Map<string, string>();
  /** Calls handed to the app that the server still accepts a result for. */
  private pending = new Set<string>();

  constructor(private cfg: LiveConfig) {
    const extra = cfg as LiveConfig & { baseUrl?: string; video?: boolean };
    this.baseUrl = extra.baseUrl;
    this.video = !!extra.video;
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      let url: string;
      let ws: WebSocket;
      try {
        url = duplexUrl(this.baseUrl);
        ws = new WebSocket(url);
      } catch (e) {
        reject(new Error(`Could not open the vLLM-Omni connection: ${e instanceof Error ? e.message : String(e)}`));
        return;
      }
      this.ws = ws;
      const hint = 'Check that the server is running in duplex mode and was started without --api-key.';
      const fail = (message: string) => {
        clearTimeout(timer);
        this.close();
        reject(new Error(message));
      };
      const timer = setTimeout(() => fail(`vLLM-Omni did not start a session at ${url}. ${hint}`), CONNECT_TIMEOUT_MS);
      ws.onopen = () => this.send(this.sessionUpdate());
      ws.onerror = () => {
        if (!this.ready) fail(`Could not connect to vLLM-Omni at ${url}. ${hint}`);
        else this.cfg.callbacks.onError('The vLLM-Omni connection had an error.');
      };
      ws.onclose = (ev) => {
        if (this.closed) return;
        if (!this.ready) fail(ev.reason || `vLLM-Omni closed the connection before the session started. ${hint}`);
        else this.end(ev.reason || 'The live connection closed.');
      };
      ws.onmessage = (ev) => {
        if (this.closed || typeof ev.data !== 'string') return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(ev.data) as Record<string, unknown>;
        } catch {
          return;
        }
        if (this.ready) this.onEvent(msg);
        else if (msg.type === 'session.created') {
          this.ready = true;
          clearTimeout(timer);
          this.lastAudioAt = Date.now();
          this.stallTimer = setInterval(() => this.fillStall(), 1000);
          resolve();
        } else if (msg.type === 'error') fail(`vLLM-Omni refused the session: ${errorText(msg)}`);
      };
    });
  }

  private send(obj: unknown) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  private sessionUpdate() {
    // The tool list is fixed for the life of the session. `modalities` is left to the deployment,
    // so a text-only one still works.
    const tools = this.cfg.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters }));
    return {
      type: 'session.update',
      session: {
        model: this.cfg.model,
        instructions: this.cfg.instructions,
        input_audio_format: 'pcm16',
        output_audio_format: 'pcm16',
        sample_rate_hz: INPUT_RATE,
        audio: { input: { sample_rate_hz: INPUT_RATE }, output: { sample_rate_hz: OUTPUT_RATE } },
        turn_detection: null,
        overlap_policy: 'listen_only',
        playback_commit_policy: 'commit_all_on_done',
        ...(tools.length ? { tools } : {}),
        extra_body: {
          auto_response: true,
          force_listen_count: 0,
          // The microphone streams silence too, so the server needn't invent any.
          silence_continuation: false,
          // Talking over the model must not discard a computer action already running.
          function_call_interrupt_policy: 'keep',
        },
      },
    };
  }

  appendAudio(pcm: Int16Array, rate: number) {
    if (!this.ready || this.closed) return;
    this.lastAudioAt = Date.now();
    const audio = resamplePcm16(pcm, rate, INPUT_RATE);
    for (let offset = 0; offset < audio.length; ) {
      const take = Math.min(audio.length - offset, UNIT_SAMPLES - this.filled);
      this.unit.set(audio.subarray(offset, offset + take), this.filled);
      this.filled += take;
      offset += take;
      if (this.filled === UNIT_SAMPLES) this.sendUnit();
    }
  }

  /** Sends the buffered second (padded with silence if short) and the latest unseen frame. */
  private sendUnit() {
    this.unit.fill(0, this.filled);
    this.send({
      type: 'input_audio_buffer.append',
      audio: bytesToBase64(bytesFromPcm16(this.unit)),
      format: 'pcm16',
      sample_rate_hz: INPUT_RATE,
      ...(this.frame ? { video_frames: [this.frame] } : {}),
    });
    this.filled = 0;
    this.frame = null;
  }

  private fillStall() {
    if (Date.now() - this.lastAudioAt >= AUDIO_STALL_MS) this.sendUnit();
  }

  appendFrame(jpegBase64: string) {
    if (this.video && !this.closed) this.frame = jpegBase64;
  }

  sendToolResult(callId: string, _name: string, output: string, imageJpeg?: string) {
    // A frame still waiting was captured before the action: drop it for the newer picture, if any.
    this.frame = null;
    if (imageJpeg) this.appendFrame(imageJpeg);
    if (!this.pending.delete(callId)) return;
    const text = output.length > MAX_TOOL_OUTPUT ? `${output.slice(0, MAX_TOOL_OUTPUT)}\n[Output cut off]` : output;
    this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output: text } });
  }

  private onEvent(ev: Record<string, unknown>) {
    const cb = this.cfg.callbacks;
    switch (String(ev.type ?? '')) {
      case 'response.output_audio.delta':
      case 'response.audio.delta': {
        if (typeof ev.delta !== 'string' || !ev.delta) break;
        const rate = typeof ev.sample_rate_hz === 'number' ? ev.sample_rate_hz : OUTPUT_RATE;
        cb.onAudioDelta(resamplePcm16(pcm16FromBytes(base64ToBytes(ev.delta)), rate, OUTPUT_RATE), OUTPUT_RATE);
        break;
      }
      case 'response.output_audio_transcript.delta':
      case 'response.audio_transcript.delta':
      case 'response.output_text.delta':
      case 'response.text.delta': {
        if (typeof ev.delta === 'string' && ev.delta) cb.onTranscript?.('assistant', ev.delta);
        break;
      }
      case 'conversation.item.input_audio_transcription.completed': {
        if (typeof ev.transcript === 'string' && ev.transcript) cb.onTranscript?.('user', ev.transcript);
        break;
      }
      case 'response.output_item.added':
      case 'response.output_item.done': {
        const item = ev.item as Record<string, unknown> | undefined;
        if (item?.type === 'function_call' && typeof item.call_id === 'string') this.names.set(item.call_id, String(item.name ?? ''));
        break;
      }
      case 'response.function_call_arguments.done': {
        const id = String(ev.call_id ?? '');
        const name = String(ev.name ?? this.names.get(id) ?? '');
        if (!id || !name || this.pending.has(id)) break;
        this.pending.add(id);
        cb.onToolCall({ id, name, args: parseJsonArgs(typeof ev.arguments === 'string' ? ev.arguments : undefined) });
        break;
      }
      case 'duplex.function_call.settled': {
        const detail = ev.event as Record<string, unknown> | undefined;
        this.pending.delete(String(detail?.call_id ?? ''));
        break;
      }
      case 'duplex.function_call.done': {
        cb.onError('The model made a malformed tool call.');
        break;
      }
      // The model decides when to yield, so queued speech is only cut when the server says so.
      case 'output_audio_buffer.cleared':
        cb.onSpeechStarted?.();
        break;
      case 'response.done': {
        const response = ev.response as Record<string, unknown> | undefined;
        if (response?.status === 'cancelled') cb.onSpeechStarted?.();
        if (response?.status === 'failed') cb.onError('vLLM-Omni could not finish a reply.');
        break;
      }
      case 'error':
        cb.onError(errorText(ev));
        break;
      case 'session.closed':
      case 'session.expired':
      case 'session.replaced':
      case 'session.resync_required':
        this.end(`The vLLM-Omni session ended (${String(ev.reason ?? ev.type)}).`);
        break;
      default:
        break;
    }
  }

  private end(reason: string) {
    if (this.closed) return;
    this.close();
    this.cfg.callbacks.onClosed(reason);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.stallTimer) clearInterval(this.stallTimer);
    this.stallTimer = null;
    try {
      // Frees the server's session slot at once instead of after its disconnect grace period.
      if (this.ready) this.send({ type: 'session.close' });
      this.ws?.close();
    } catch {
      // Already closed.
    }
    this.ws = null;
  }
}

/** Errors are `{ error: { message } }`, or `{ error: "…" }` during the handshake. */
function errorText(ev: Record<string, unknown>) {
  const error = ev.error as string | { message?: unknown; code?: unknown } | undefined;
  if (typeof error === 'string') return error;
  return String(error?.message ?? error?.code ?? 'vLLM-Omni reported an error.');
}
