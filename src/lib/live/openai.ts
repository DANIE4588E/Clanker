import { base64ToBytes, bytesFromPcm16, bytesToBase64, pcm16FromBytes, resamplePcm16 } from './pcm';
import { parseJsonArgs, type LiveAdapter, type LiveConfig } from './types';

/**
 * OpenAI Realtime over WebSocket (GA protocol). Browsers can't set headers on a WebSocket, so the
 * key goes in the `openai-insecure-api-key.<key>` subprotocol, as OpenAI documents for browser use.
 * Audio: PCM16 24 kHz both ways. Server VAD decides turns; images are added as conversation items.
 */
export class OpenAIRealtimeAdapter implements LiveAdapter {
  private ws: WebSocket | null = null;
  private calls = new Map<string, { name: string; args: string }>();
  private closed = false;

  constructor(private cfg: LiveConfig) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      let opened = false;
      const url = `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(this.cfg.model)}`;
      let ws: WebSocket;
      try {
        ws = new WebSocket(url, ['realtime', `openai-insecure-api-key.${this.cfg.apiKey}`]);
      } catch (e) {
        reject(new Error(`Could not open the realtime connection: ${e instanceof Error ? e.message : String(e)}`));
        return;
      }
      this.ws = ws;
      ws.onopen = () => {
        opened = true;
        this.send(this.sessionUpdate());
        resolve();
      };
      ws.onerror = () => {
        if (!opened) reject(new Error('Could not connect to OpenAI Realtime. Check the API key, the endpoint and the model name.'));
        else this.cfg.callbacks.onError('The realtime connection had an error.');
      };
      ws.onclose = (ev) => {
        if (this.closed) return;
        this.closed = true;
        if (!opened) reject(new Error('OpenAI Realtime closed the connection before the session started. Check the API key and model.'));
        else this.cfg.callbacks.onClosed(ev.reason || 'The live connection closed.');
      };
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        try {
          this.onEvent(JSON.parse(ev.data) as Record<string, unknown>);
        } catch {
          // Ignore malformed frames.
        }
      };
    });
  }

  private send(obj: unknown) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  private sessionUpdate() {
    return {
      type: 'session.update',
      session: {
        type: 'realtime',
        output_modalities: ['audio'],
        instructions: this.cfg.instructions,
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24000 },
            turn_detection: { type: 'server_vad' },
            transcription: {},
          },
          output: { format: { type: 'audio/pcm', rate: 24000 }, voice: 'marin' },
        },
        tools: this.cfg.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters })),
        tool_choice: 'auto',
      },
    };
  }

  appendAudio(pcm: Int16Array, rate: number) {
    const audio = rate === 24000 ? pcm : resamplePcm16(pcm, rate, 24000);
    this.send({ type: 'input_audio_buffer.append', audio: bytesToBase64(bytesFromPcm16(audio)) });
  }

  appendFrame(jpegBase64: string) {
    // A conversation item alone doesn't make the model speak; the next turn sees the picture.
    this.send({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_image', image_url: `data:image/jpeg;base64,${jpegBase64}` }],
      },
    });
  }

  sendToolResult(callId: string, _name: string, output: string, imageJpeg?: string) {
    if (imageJpeg) this.appendFrame(imageJpeg);
    this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output } });
    this.send({ type: 'response.create' });
  }

  private onEvent(ev: Record<string, unknown>) {
    const cb = this.cfg.callbacks;
    switch (String(ev.type ?? '')) {
      case 'response.output_audio.delta':
      case 'response.audio.delta': {
        if (typeof ev.delta === 'string' && ev.delta) cb.onAudioDelta(pcm16FromBytes(base64ToBytes(ev.delta)), 24000);
        break;
      }
      case 'response.output_audio_transcript.delta':
      case 'response.output_text.delta':
      case 'response.audio_transcript.delta': {
        if (typeof ev.delta === 'string' && ev.delta) cb.onTranscript?.('assistant', ev.delta);
        break;
      }
      case 'conversation.item.input_audio_transcription.completed': {
        if (typeof ev.transcript === 'string' && ev.transcript) cb.onTranscript?.('user', ev.transcript);
        break;
      }
      case 'input_audio_buffer.speech_started': {
        cb.onSpeechStarted?.();
        break;
      }
      case 'response.output_item.added': {
        const item = ev.item as Record<string, unknown> | undefined;
        if (item && (item.type === 'function_call' || item.type === 'mcp_call') && typeof item.call_id === 'string') {
          this.calls.set(item.call_id, { name: String(item.name ?? ''), args: '' });
        }
        break;
      }
      case 'response.function_call_arguments.delta': {
        const c = typeof ev.call_id === 'string' ? this.calls.get(ev.call_id) : undefined;
        if (c && typeof ev.delta === 'string') c.args += ev.delta;
        break;
      }
      case 'response.function_call_arguments.done': {
        const id = String(ev.call_id ?? '');
        const c = this.calls.get(id);
        this.calls.delete(id);
        const name = String(ev.name ?? c?.name ?? '');
        const raw = typeof ev.arguments === 'string' ? ev.arguments : c?.args;
        if (name && id) cb.onToolCall({ id, name, args: parseJsonArgs(raw) });
        break;
      }
      case 'error': {
        const err = ev.error as Record<string, unknown> | undefined;
        cb.onError(String(err?.message ?? 'OpenAI Realtime reported an error.'));
        break;
      }
      default:
        break;
    }
  }

  close() {
    this.closed = true;
    try {
      this.ws?.close();
    } catch {
      // Already closed.
    }
    this.ws = null;
  }
}
