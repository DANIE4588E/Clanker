import { getJson, joinUrl, readSSE, request, streamError } from './http';
import { isTopEffort } from './effort';
import { claudeOutputLimit, claudeVersion, optionsForModel } from './modelOptions';
import type { Endpoint, ProviderAdapter, StreamUsage, ToolCall, Truncation, WireMessage } from './types';

const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];

const CACHE = { type: 'ephemeral' };
// Costs more to write than the usual 5 minutes, and far less than writing the history again.
const LONG_CACHE = { type: 'ephemeral', ttl: '1h' };

const isDirect = (endpoint: Endpoint) => /(^|\/\/|\.)(?:api\.)?anthropic\.com/i.test(endpoint.baseUrl);

/**
 * Where each chat's last request left a cache entry the next can read, by cacheKey: the index of the
 * message. A breakpoint only finds entries up to 20 blocks before it, and an Orchestrator's other
 * model can add far more than that between two requests of this one.
 */
const cacheEnds = new Map<string, number>();
export const cacheEndOf = (cacheKey?: string) => (cacheKey ? cacheEnds.get(cacheKey) : undefined);

/** Once a request was accepted. Its last turn may carry a one-off request, so it's the one before that counts. */
export function keepCacheEnd(cacheKey: string | undefined, messages: WireMessage[]) {
  if (!cacheKey) return;
  const at = messages.flatMap((m, i) => (m.role === 'assistant' ? [] : [i])).at(-2);
  if (at == null) cacheEnds.delete(cacheKey);
  else cacheEnds.set(cacheKey, at);
}

// Thinking budgets for models that only take `type: "enabled"` (4.5-era and older).
const EXTENDED_BUDGETS: Record<string, number> = { low: 2048, medium: 8192, high: 16384, xhigh: 24576, max: 30000 };

// Of a model's own output limit, what a thinking budget leaves for the answer.
const ANSWER_ROOM = 8192;

/** Models before Opus 4.6 don't take adaptive thinking; they need `type: "enabled"` + a budget. */
function isLegacyExtended(model: string) {
  const v = claudeVersion(model);
  return !!v && (v[0] < 4 || (v[0] === 4 && v[1] <= 5));
}

/**
 * Effort alone doesn't switch thinking on: on 4.5-era and older models it needs
 * `thinking: {type: "enabled", budget_tokens}`, on 4.6–4.8 `thinking: {type: "adaptive"}`,
 * and on thinking-by-default models the summary display defaults to "omitted". Ask for
 * readable thinking whenever an effort level is set.
 */
function thinkingBody(endpoint: Endpoint, model: string, effort?: string, maxOutput?: number) {
  if (!effort) return {};
  if (effort === 'off' || effort === 'none') return { thinking: { type: 'disabled' } };
  if (isLegacyExtended(model)) {
    // The top stop of a model's range is that model's ceiling whatever it is called, so it gets the
    // biggest budget the app asks for; the per-name budgets are for levels below the ceiling.
    const ceiling = isTopEffort(endpoint.efforts?.[model], effort);
    const budget = Math.min(
      ceiling ? EXTENDED_BUDGETS.max : EXTENDED_BUDGETS[effort] ?? 8192,
      maxOutput ? maxOutput - 1 : (claudeOutputLimit(model) ?? Infinity) - ANSWER_ROOM
    );
    if (budget < 1024) return { thinking: { type: 'disabled' } };
    return { thinking: { type: 'enabled', budget_tokens: budget }, max_tokens: budget + ANSWER_ROOM };
  }
  // `display` is an Anthropic-first field; some proxies 400 on unknown fields, so only
  // send it to api.anthropic.com. Adaptive still enables thinking on the rest.
  return {
    thinking: isDirect(endpoint) ? { type: 'adaptive', display: 'summarized' } : { type: 'adaptive' },
    max_tokens: 32000,
  };
}

export type AnthropicModel = {
  id: string;
  max_input_tokens?: number;
  max_tokens?: number | null;
  capabilities?: { effort?: { supported?: boolean } & Record<string, { supported?: boolean } | boolean | undefined> };
};

/**
 * The output limit the API reports, where it isn't the one the app already goes by. A limit that
 * comes with a listing is saved as the model's setting, so leaving out the usual one keeps the
 * setting free for a cap of the user's own, which refreshing the models would otherwise replace.
 */
export function outputLimitOfAnthropicModel(model: AnthropicModel) {
  const limit = model.max_tokens;
  return limit && limit > 0 && limit !== claudeOutputLimit(model.id) ? { maxOutputTokens: limit } : {};
}

/** Reads the levels marked supported in the model's capability tree, e.g. `effort.max.supported`. */
export function effortsOfAnthropicModel(model: AnthropicModel) {
  const effort = model.capabilities?.effort;
  if (!effort?.supported) return undefined;
  const levels = Object.keys(effort).filter((k) => {
    const v = effort[k];
    return typeof v === 'object' && v?.supported;
  });
  levels.sort((a, b) => (EFFORT_ORDER.indexOf(a) + 1 || 99) - (EFFORT_ORDER.indexOf(b) + 1 || 99));
  return levels.length ? levels : undefined;
}

function headers(endpoint: Endpoint, apiKey?: string) {
  return {
    'anthropic-version': '2023-06-01',
    ...(apiKey ? { 'x-api-key': apiKey } : {}),
    ...endpoint.headers,
  };
}

export function buildAnthropicBody({
  endpoint,
  model,
  messages,
  system,
  systemPrefix,
  effort,
  tools,
  cacheEnd,
  longCache,
}: {
  endpoint: Endpoint;
  model: string;
  messages: WireMessage[];
  system?: string;
  systemPrefix?: string;
  effort?: string;
  tools?: { name: string; description: string; parameters: Record<string, unknown> }[];
  /** See cacheEndOf. */
  cacheEnd?: number;
  longCache?: boolean;
}) {
  // Anthropic only caches up to explicit breakpoints. History is append-only, so mark the end of
  // this request and the end of the previous one (the user turn before), so each request reads
  // what the last one wrote; the system prompt gets one too, shared by every chat. The fourth and last
  // goes where this chat's previous request ended, when other turns have come in between.
  const wire = messages.map(toAnthropic);
  // When continuing mid-text, the final message is an assistant prefill: Anthropic rejects
  // trailing whitespace on it and rejects enabling thinking alongside a prefill.
  const trailing = wire[wire.length - 1];
  if (trailing?.role === 'assistant') {
    const lastBlock = trailing.content[trailing.content.length - 1];
    if (lastBlock?.type === 'text' && typeof lastBlock.text === 'string') {
      const trimmed = lastBlock.text.trimEnd();
      if (trimmed) trailing.content[trailing.content.length - 1] = { ...lastBlock, text: trimmed };
      else trailing.content.pop();
    }
    if (!trailing.content.length) wire.pop();
  }
  const prefilling = wire[wire.length - 1]?.role === 'assistant';
  const maxOutput = optionsForModel(endpoint, model)?.maxOutputTokens;
  const outputLimit = maxOutput ?? claudeOutputLimit(model);
  const thinking = effort && !prefilling ? thinkingBody(endpoint, model, effort, maxOutput) : {};
  const cache = longCache && isDirect(endpoint) ? LONG_CACHE : CACHE;
  const marked = new Set(wire.filter((m) => m.role === 'user').slice(-2));
  const before = cacheEnd == null ? undefined : wire[cacheEnd];
  if (before?.role === 'user') marked.add(before);
  for (const m of marked) {
    const last = m.content.length - 1;
    if (last >= 0) m.content[last] = { ...m.content[last], cache_control: cache };
  }
  const systemBlocks: Record<string, unknown>[] = [];
  if (systemPrefix) systemBlocks.push({ type: 'text', text: systemPrefix, ...(system ? {} : { cache_control: cache }) });
  if (system) systemBlocks.push({ type: 'text', text: system, cache_control: cache });

  return {
    model,
    stream: true,
    // For models not known by name. Thinking counts toward max_tokens, so it asks for more.
    max_tokens: 8192,
    ...(systemBlocks.length ? { system: systemBlocks } : {}),
    ...(effort && !prefilling && thinking.thinking?.type !== 'disabled' ? { output_config: { effort } } : {}),
    ...thinking,
    ...(outputLimit ? { max_tokens: outputLimit } : {}),
    ...(tools?.length
      ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) }
      : {}),
    messages: wire,
  };
}

export async function consumeAnthropicStream(
  res: { body: ReadableStream<Uint8Array> | null },
  callbacks: {
    onToken: (text: string) => void;
    onReasoning?: (text: string) => void;
    onToolDraft?: (draft: { index: number; id: string; name: string; args: string }) => void;
  }
) {
  const { onToken, onReasoning, onToolDraft } = callbacks;
  // Tool-use and thinking blocks by stream index, assembled from their deltas.
  const blocks: Record<number, Record<string, any>> = {};
  const toolCalls: ToolCall[] = [];
  const thinking: unknown[] = [];
  const usage: StreamUsage = {};
  let truncated: Truncation | undefined;
  for await (const data of readSSE(res)) {
    const event = JSON.parse(data);
    if (event.type === 'error') throw streamError(event.error);
    // Prompt counts come at the start; the output count grows in message_delta to its total.
    if (event.type === 'message_start' && event.message?.usage) {
      const u = event.message.usage;
      usage.cached = u.cache_read_input_tokens ?? 0;
      usage.input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + usage.cached;
    }
    if (event.type === 'message_delta' && typeof event.usage?.output_tokens === 'number') usage.output = event.usage.output_tokens;
    if (event.type === 'message_delta') {
      const stop = event.delta?.stop_reason;
      if (stop === 'max_tokens') truncated = 'output';
      else if (stop === 'model_context_window_exceeded') truncated = 'context';
    }
    if (event.type === 'content_block_start') {
      const block = event.content_block;
      if (block?.type === 'tool_use') {
        blocks[event.index] = { type: 'tool_use', id: block.id, name: block.name, json: '' };
        onToolDraft?.({ index: event.index, id: block.id, name: block.name, args: '' });
      }
      if (block?.type === 'thinking') blocks[event.index] = { type: 'thinking', thinking: block.thinking ?? '', signature: '' };
      // Redacted thinking is opaque, but has to be replayed like the rest.
      if (block?.type === 'redacted_thinking') thinking.push(block);
    }
    if (event.type === 'content_block_delta') {
      const block = blocks[event.index];
      const delta = event.delta;
      if (delta?.type === 'text_delta') onToken(delta.text);
      if (delta?.type === 'input_json_delta' && block) {
        block.json += delta.partial_json ?? '';
        onToolDraft?.({ index: event.index, id: block.id, name: block.name, args: block.json });
      }
      if (delta?.type === 'signature_delta' && block) block.signature += delta.signature ?? '';
      // Summarized thinking streams as summary_delta instead of thinking_delta.
      const thought = delta?.type === 'thinking_delta' ? delta.thinking : delta?.type === 'summary_delta' ? (delta.summary ?? delta.text) : '';
      if (thought) {
        onReasoning?.(thought);
        if (block?.type === 'thinking') block.thinking += thought;
      }
    }
    if (event.type === 'content_block_stop') {
      const block = blocks[event.index];
      if (block?.type === 'tool_use') {
        let input: Record<string, unknown> = {};
        try {
          input = block.json ? JSON.parse(block.json) : {};
        } catch {
          input = { _raw: block.json };
        }
        toolCalls.push({ id: block.id, name: block.name, input });
      }
      if (block?.type === 'thinking') thinking.push({ type: 'thinking', thinking: block.thinking, signature: block.signature });
    }
    if (event.type === 'message_stop') break;
  }
  return { toolCalls, thinking: thinking.length ? thinking : undefined, usage, ...(truncated ? { truncated } : {}) };
}

export const anthropic: ProviderAdapter = {
  async listModels(endpoint, apiKey) {
    const json = await getJson(joinUrl(endpoint.baseUrl, 'v1/models?limit=1000'), headers(endpoint, apiKey));
    return {
      models: ((json.data ?? []) as AnthropicModel[]).map((m) => ({
        id: m.id,
        efforts: effortsOfAnthropicModel(m),
        contextLength: m.max_input_tokens,
        ...outputLimitOfAnthropicModel(m),
      })),
    };
  },

  async stream({ endpoint, apiKey, model, messages, system, effort, tools, cacheKey, longCache, signal, onToken, onReasoning, onToolDraft }) {
    const body = buildAnthropicBody({ endpoint, model, messages, system, effort, tools, cacheEnd: cacheEndOf(cacheKey), longCache });
    const res = await request(joinUrl(endpoint.baseUrl, 'v1/messages'), {
      headers: { Accept: 'text/event-stream', ...headers(endpoint, apiKey) },
      body,
      signal,
    });
    keepCacheEnd(cacheKey, messages);
    return consumeAnthropicStream(res, { onToken, onReasoning, onToolDraft });
  },
};

function toAnthropic(m: WireMessage): { role: string; content: Record<string, unknown>[] } {
  if (m.role === 'tool') {
    return {
      role: 'user',
      content: (m.results ?? []).map((r) => ({
        type: 'tool_result',
        tool_use_id: r.callId,
        content: [
          { type: 'text', text: r.output || '(no output)' },
          ...(r.images ?? []).map((img) => ({
            type: 'image',
            source: { type: 'base64', media_type: img.mimeType, data: img.base64 },
          })),
        ],
        ...(r.isError ? { is_error: true } : {}),
      })),
    };
  }
  return {
    role: m.role,
    content: [
      ...((m.toolCalls?.length ? (m.thinking ?? []) : []) as Record<string, unknown>[]),
      ...m.images.map((img) => ({
        type: 'image',
        source: { type: 'base64', media_type: img.mimeType, data: img.base64 },
      })),
      ...(m.files ?? []).map((file) => ({
        type: 'document',
        source: { type: 'base64', media_type: file.mimeType, data: file.base64 },
      })),
      // Anthropic rejects empty text blocks.
      ...(m.text ? [{ type: 'text', text: m.text }] : []),
      ...(m.toolCalls ?? []).map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.input })),
    ],
  };
}
