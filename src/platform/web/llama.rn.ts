/**
 * llama.rn runs GGUF models on a phone. The desktop app doesn't bundle it: point an Ollama or
 * LM Studio endpoint at the model instead.
 */
const unavailable = () => {
  throw new Error('On-device models run on the phone app. On a PC, add an Ollama or LM Studio endpoint in Settings → Providers.');
};

export const initLlama = async () => unavailable();
export const releaseAllLlama = async () => {};
export const loadLlamaModelInfo = async () => unavailable();
export const toggleNativeLog = async () => {};
export const addNativeLogListener = () => ({ remove() {} });
export class LlamaContext {
  constructor() {
    unavailable();
  }
}
export default { initLlama, releaseAllLlama, loadLlamaModelInfo };
