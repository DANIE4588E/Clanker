import { withSavedHeaders } from '../secrets';
import { anthropic } from './anthropic';
import { antigravity } from './antigravity';
import { claudeSub } from './claudeSub';
import { codex } from './codex';
import { embed, geminiEmbeddingModels, looksLikeEmbedding, type EmbedOptions } from './embed';
import { gemini } from './gemini';
import { local } from './local';
import { ollama } from './ollama';
import { ProviderError } from './http';
import { filterModelInputs, modelEffortValue, modelMediaInputs, optionsForModel } from './modelOptions';
import { openai } from './openai';
import { baseUrls, forgetBaseUrl, resolveBaseUrl } from './reach';
import { withProviderRetries } from './retry';
import { isSubscriptionType } from './types';
import type { Endpoint, ProviderAdapter, ProviderType } from './types';

/**
 * Sends each request to whichever of the endpoint's URLs answers. If the request can't reach the
 * server before anything streams back (the network changed since the last probe), it probes again
 * and retries once on the newly picked URL.
 */
async function failover<T>(
  given: Endpoint,
  signal: AbortSignal | undefined,
  run: (endpoint: Endpoint) => Promise<T>,
  started = () => false
): Promise<T> {
  // Headers live in the keychain; an endpoint read just after launch may not have them yet.
  const endpoint = await withSavedHeaders(given);
  if (baseUrls(endpoint).length < 2) return run(endpoint);
  const url = await resolveBaseUrl(endpoint, signal);
  try {
    return await run({ ...endpoint, baseUrl: url });
  } catch (e) {
    // An HTTP error means the server was reached; only unreachable ones are worth another URL.
    if (e instanceof ProviderError || signal?.aborted || started()) throw e;
    forgetBaseUrl(endpoint);
    const next = await resolveBaseUrl(endpoint, signal);
    if (next === url) throw e;
    return run({ ...endpoint, baseUrl: next });
  }
}

function withFailover(adapter: ProviderAdapter): ProviderAdapter {
  return {
    listModels: (endpoint, apiKey) => withProviderRetries(
      () => failover(endpoint, undefined, (e) => adapter.listModels(e, apiKey)),
      { subscription: isSubscriptionType(endpoint.type) }
    ),
    stream: (opts) => {
      const options = optionsForModel(opts.endpoint, opts.model);
      const messages = filterModelInputs(opts.messages, modelMediaInputs(opts.endpoint, options));
      let started = false;
      const mark =
        <A extends unknown[]>(fn: (...args: A) => void) =>
        (...args: A) => {
          started = true;
          fn(...args);
        };
      // Retry this request only, below the agent/tool loop: completed steps stay completed.
      return withProviderRetries(
        () => failover(
          opts.endpoint,
          opts.signal,
          (endpoint) => adapter.stream({
            ...opts,
            endpoint,
            messages,
            effort: modelEffortValue(options, opts.effort),
            onToken: mark(opts.onToken),
            onReasoning: mark(opts.onReasoning ?? (() => {})),
            onToolDraft: mark(opts.onToolDraft ?? (() => {})),
          }),
          () => started
        ),
        { signal: opts.signal, hasStarted: () => started, subscription: isSubscriptionType(opts.endpoint.type) }
      );
    },
  };
}

const adapters: Record<ProviderType, ProviderAdapter> = {
  openai: withFailover(openai),
  anthropic: withFailover(anthropic),
  ollama: withFailover(ollama),
  gemini: withFailover(gemini),
  codex: withFailover(codex),
  claude: withFailover(claudeSub),
  antigravity: withFailover(antigravity),
  // Nothing to fail over to on the phone itself.
  local,
};

export function getAdapter(type: ProviderType) {
  return adapters[type];
}

/** The embedding of each text, from whichever of the endpoint's URLs answers. */
export const embedTexts = (opts: EmbedOptions) =>
  failover(opts.endpoint, opts.signal, (endpoint) => embed({ ...opts, endpoint }));

/** The embedding models an endpoint lists. */
export async function embeddingModels(endpoint: Endpoint, apiKey?: string): Promise<string[]> {
  if (endpoint.type === 'gemini') return failover(endpoint, undefined, (e) => geminiEmbeddingModels(e, apiKey));
  const { models } = await getAdapter(endpoint.type).listModels(endpoint, apiKey);
  return models.map((m) => m.id).filter(looksLikeEmbedding);
}

export const PROVIDER_LABELS: Record<ProviderType, string> = {
  openai: 'OpenAI-compatible',
  anthropic: 'Anthropic',
  ollama: 'Ollama',
  gemini: 'Google Gemini',
  codex: 'Codex subscription',
  claude: 'Claude subscription',
  antigravity: 'Antigravity subscription',
  local: 'llama.cpp',
};

export type Preset = {
  name: string;
  type: ProviderType;
  baseUrl: string;
  needsKey: boolean;
  models?: string[];
};

export const PRESETS: Preset[] = [
  { name: 'OpenAI', type: 'openai', baseUrl: 'https://api.openai.com/v1', needsKey: true },
  { name: 'Anthropic', type: 'anthropic', baseUrl: 'https://api.anthropic.com', needsKey: true },
  { name: 'Gemini', type: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', needsKey: true },
  { name: 'OpenRouter', type: 'openai', baseUrl: 'https://openrouter.ai/api/v1', needsKey: true },
  { name: 'Groq', type: 'openai', baseUrl: 'https://api.groq.com/openai/v1', needsKey: true },
  { name: 'Ollama', type: 'ollama', baseUrl: 'http://192.168.1.10:11434', needsKey: false },
  { name: 'LM Studio', type: 'openai', baseUrl: 'http://192.168.1.10:1234/v1', needsKey: false },
  { name: 'Custom', type: 'openai', baseUrl: '', needsKey: false },
];

export * from './effort';
export { canEmbed, looksLikeEmbedding, type EmbedUse } from './embed';
export { ProviderError } from './http';
export { resolveBaseUrl } from './reach';
export * from './types';
