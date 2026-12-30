/**
 * The bits of whisper.rn (0.7.4) this app uses. The package ships its own types, but its
 * `exports` map has no "." entry, so TypeScript can't resolve them from a bare import.
 */
declare module 'whisper.rn' {
  export type TranscribeHandle = {
    stop: () => Promise<void>;
    promise: Promise<{ result: string; isAborted?: boolean }>;
  };
  export type SpeechContext = {
    transcribe: (filePathOrBase64: string | number, options?: Record<string, unknown>) => TranscribeHandle;
    /** Signed 16-bit 16 kHz mono PCM, without a WAV header. */
    transcribeData: (data: string | ArrayBuffer, options?: Record<string, unknown>) => TranscribeHandle;
    release: () => Promise<void>;
  };
  export function initWhisper(opts: { filePath: string | number; isBundleAsset?: boolean; useGpu?: boolean }): Promise<SpeechContext>;
  export function initParakeet(opts: { filePath: string | number; isBundleAsset?: boolean; useGpu?: boolean }): Promise<SpeechContext>;
}
