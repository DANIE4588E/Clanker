import { base64ToBytes, bytesFromPcm16, bytesToBase64, pcm16FromBytes } from './pcm';
import { pick, type LiveAdapter, type LiveConfig } from './types';

/**
 * Gemini Live (BidiGenerateContent) over WebSocket. Microphone PCM16 at 16 kHz goes in as
 * realtimeInput.audio; screen frames go in as realtimeInput.video at most once a second; the model
 * answers with 24 kHz PCM16 turns or toolCall messages, and hears tool results in toolResponse.
 */

async function parseMessage(data: unknown): Promise<Record<string, unknown> | null> {
  try {
    if (typeof data === 'string') return JSON.parse(data) as Record<string, unknown>;
    if (typeof Blob !== 'undefined' && data instanceof Blob) return JSON.parse(await data.text()) as Record<string, unknown>;
    if (data instanceof ArrayBuffer) return JSON.parse(new TextDecoder().decode(new Uint8Array(data))) as Record<string, unknown>;
  } catch {
    // Malformed frame.
  }
  return null;
}

export class GeminiLiveAdapter implements LiveAdapter {
  private ws: WebSocket | null = null;
  private ready = false;
  private closed = false;
  private lastFrameAt = 0;
  private pendingFrames: string[] = [];

  constructor(private cfg: LiveConfig) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const base = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.ApiService.BidiGenerateContent';
      let ws: WebSocket;
      try {
        ws = new WebSocket(`${base}?key=${encodeURIComponent(this.cfg.apiKey)}`);
      } catch (e) {
        reject(new Error(`Could not open the Gemini Live connection: ${e instanceof Error ? e.message : String(e)}`));
        return;
      }
      this.ws = ws;
      const timer = setTimeout(() => {
        if (!this.ready) reject(new Error('Gemini Live did not confirm the session setup. Check the API key and model name.'));
      }, 15000);
      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            setup: {
              model: `models/${this.cfg.model.replace(/^models\//, '')}`,
              generationConfig: { responseModalities: ['AUDIO'] },
              systemInstruction: { parts: [{ text: this.cfg.instructions }] },
              tools: [{ functionDeclarations: this.cfg.tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }],
              outputAudioTranscription: {},
              inputAudioTranscription: {},
            },
          })
        );
      };
      ws.onerror = () => {
        if (!this.ready) reject(new Error('Could not connect to Gemini Live. Check the API key, the endpoint and the model name.'));
        else this.cfg.callbacks.onError('The Gemini Live connection had an error.');
      };
      ws.onclose = (ev) => {
        if (this.closed) return;
        this.closed = true;
        clearTimeout(timer);
        if (!this.ready) reject(new Error('Gemini Live closed the connection before the session started. Check the API key and model.'));
        else this.cfg.callbacks.onClosed(ev.reason || 'The live connection closed.');
      };
      ws.onmessage = (ev) => {
        void parseMessage(ev.data).then((msg) => {
          if (!msg) return;
          if (msg.setupComplete || msg.setup_complete) {
            this.ready = true;
            clearTimeout(timer);
            for (const frame of this.pendingFrames.splice(0)) this.sendVideo(frame);
            resolve();
            return;
          }
          this.onEvent(msg);
        });
      };
    });
  }

  private send(obj: unknown) {
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  appendAudio(pcm: Int16Array, rate: number) {
    if (rate !== 16000) return; // The recorder delivers 16 kHz, which is what Gemini Live expects.
    const data = bytesToBase64(bytesFromPcm16(pcm));
    this.send({ realtimeInput: { audio: { data, mimeType: 'audio/pcm;rate=16000' } } });
  }

  private sendVideo(jpegBase64: string) {
    this.send({ realtimeInput: { video: { data: jpegBase64, mimeType: 'image/jpeg' } } });
  }

  appendFrame(jpegBase64: string) {
    if (!this.ready) {
      if (this.pendingFrames.length < 2) this.pendingFrames.push(jpegBase64);
      return;
    }
    // The Live API takes at most one video frame per second.
    const now = Date.now();
    if (now - this.lastFrameAt < 1000) return;
    this.lastFrameAt = now;
    this.sendVideo(jpegBase64);
  }

  sendToolResult(callId: string, name: string, output: string, imageJpeg?: string) {
    const response: Record<string, unknown> = { output };
    const functionResponse: Record<string, unknown> = { name, response };
    if (callId) functionResponse.id = callId;
    this.send({ toolResponse: { functionResponses: [functionResponse] } });
    if (imageJpeg) {
      // Fresh picture after the action, even inside the one-per-second frame budget.
      this.lastFrameAt = Date.now();
      this.sendVideo(imageJpeg);
    }
  }

  private onEvent(msg: Record<string, unknown>) {
    const cb = this.cfg.callbacks;
    const error = pick<Record<string, unknown>>(msg, 'error');
    if (error) {
      cb.onError(String(pick(error, 'message') ?? 'Gemini Live reported an error.'));
      return;
    }
    const toolCall = pick<Record<string, unknown>>(msg, 'toolCall', 'tool_call');
    if (toolCall) {
      const calls = pick<Record<string, unknown>[]>(toolCall, 'functionCalls', 'function_calls') ?? [];
      for (const c of calls) {
        const name = String(pick(c, 'name') ?? '');
        const id = String(pick(c, 'id') ?? `${name}-${Date.now()}`);
        const args = pick<Record<string, unknown>>(c, 'args') ?? {};
        if (name) cb.onToolCall({ id, name, args });
      }
      return;
    }
    const sc = pick<Record<string, unknown>>(msg, 'serverContent', 'server_content');
    if (!sc) return;
    if (sc.interrupted) cb.onSpeechStarted?.();
    const turn = pick<Record<string, unknown>>(sc, 'modelTurn', 'model_turn');
    const parts = pick<Record<string, unknown>[]>(turn, 'parts') ?? [];
    for (const part of parts) {
      const inline = pick<Record<string, unknown>>(part, 'inlineData', 'inline_data');
      const data = inline && typeof inline.data === 'string' ? inline.data : null;
      if (data) cb.onAudioDelta(pcm16FromBytes(base64ToBytes(data)), 24000);
      const text = typeof part.text === 'string' ? part.text : null;
      if (text) cb.onTranscript?.('assistant', text);
    }
    const outTranscript = pick<Record<string, unknown>>(sc, 'outputTranscription', 'output_transcription');
    const outText = outTranscript && typeof outTranscript.text === 'string' ? outTranscript.text : null;
    if (outText) cb.onTranscript?.('assistant', outText);
    const inTranscript = pick<Record<string, unknown>>(sc, 'inputTranscription', 'input_transcription');
    const inText = inTranscript && typeof inTranscript.text === 'string' ? inTranscript.text : null;
    if (inText) cb.onTranscript?.('user', inText);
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
