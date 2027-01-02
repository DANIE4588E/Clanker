/** Shared shapes for the realtime (speech-to-speech) live computer-use adapters. */

export type LiveToolCall = { id: string; name: string; args: Record<string, unknown> };

export type LiveCallbacks = {
  onStatus: (text: string) => void;
  onTranscript?: (role: 'user' | 'assistant', text: string) => void;
  onToolCall: (call: LiveToolCall) => void;
  onAudioDelta: (pcm: Int16Array, rate: number) => void;
  /** The user spoke over the model: stop playing its queued audio. */
  onSpeechStarted?: () => void;
  onClosed: (reason: string) => void;
  onError: (message: string) => void;
};

export type LiveToolDef = { name: string; description: string; parameters: Record<string, unknown> };

export type LiveConfig = {
  apiKey: string;
  baseUrl?: string;
  /** Only explicit computer sessions may stream screen frames. */
  video?: boolean;
  model: string;
  instructions: string;
  /** Whether the model should speak its steps (the adapter still sends instructions either way). */
  speak: boolean;
  tools: LiveToolDef[];
  callbacks: LiveCallbacks;
};

export type LiveAdapter = {
  connect(): Promise<void>;
  /** Microphone audio as mono PCM16 at the given rate. */
  appendAudio(pcm: Int16Array, rate: number): void;
  /** A JPEG screenshot (base64) of the screen in use. */
  appendFrame(jpegBase64: string): void;
  sendToolResult(callId: string, name: string, output: string, imageJpeg?: string): void;
  close(): void;
};

export function parseJsonArgs(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Reads the first present key of an object (the two realtime APIs vary between camel and snake case). */
export function pick<T = unknown>(obj: unknown, ...keys: string[]): T | undefined {
  if (!obj || typeof obj !== 'object') return undefined;
  const rec = obj as Record<string, unknown>;
  for (const k of keys) {
    if (rec[k] !== undefined && rec[k] !== null) return rec[k] as T;
  }
  return undefined;
}
