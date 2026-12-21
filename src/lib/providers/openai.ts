import { guessEfforts } from './effort';
import { isOpenAINative, optionsForModel } from './modelOptions';
import { getJson, joinUrl, readSSE, request, streamError } from './http';
import { uid } from '../storage';
import type {
  EffortParam,
  Endpoint,
  ModelInfo,
  ModelMediaInput,
  ProviderAdapter,
  StreamUsage,
  ToolCall,
  WireMessage,
} from './types';

function headers(endpoint: Endpoint, apiKey?: string) {
  return { ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}), ...endpoint.headers };
}

/**
 * The `metadata` block of a llama-swap model's config, passed on as written, except that
 * `reasoning` becomes `{ supported, efforts }` when the model's `capabilities` declare reasoning.
 */
type LlamaSwapMeta = {
  reasoning?: boolean | { supported?: boolean; efforts?: unknown };
  /** Effort levels mapped to the value the template takes; empty where the model has no such level. */
  thinkingLevelMap?: Record<string, string | null>;
  compat?: { chatTemplateKwargs?: Record<string, unknown> };
  /** Output cap, in the config format pi and similar agents read. */
  maxTokens?: unknown;
  deployedInputModalities?: unknown;
};

type OpenAIModel = {
  id: string;
  owned_by?: string;
  /** OpenRouter lists the request parameters each model accepts; llama-swap lists only the tool ones. */
  supported_parameters?: string[];
  /** Input and output modalities (OpenRouter, llama-swap); older llama-swap sent them, and the context window, under `capabilities`. */
  architecture?: { input_modalities?: unknown; output_modalities?: unknown };
  capabilities?: {
    in?: unknown;
    out?: unknown;
    context?: unknown;
    /** llama-swap's Anthropic-style reasoning capabilities: which effort levels, and whether thinking can be turned off. */
    effort?: Record<string, unknown>;
    thinking?: { supported?: unknown; types?: { disabled?: { supported?: unknown } } };
  };
  /** OpenRouter-style reasoning block, which llama-swap also serves. */
  reasoning?: { mandatory?: unknown; supported_efforts?: unknown };
  /** Vercel AI Gateway-style reasoning controls, which llama-swap also serves. */
  reasoning_options?: { type?: unknown; values?: unknown }[];
  /** Context window: OpenRouter's `context_length`, Groq's `context_window`, LM Studio's `max_context_length`. */
  context_length?: number;
  context_window?: number;
  max_context_length?: number;
  /** llama-swap repeats the context window as `n_ctx` and passes on its config metadata as `llamaswap`. */
  meta?: { n_ctx?: number; llamaswap?: LlamaSwapMeta };
};

const isOpenRouter = (endpoint: Endpoint) => endpoint.baseUrl.includes('openrouter.ai');

const LEVEL_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

const positive = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined);

/** The strings in a list, trimmed and lowercased; undefined when it isn't a list. */
function strings(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim().toLowerCase());
  return [...new Set(list)];
}

function contextOf(m: OpenAIModel) {
  return (
    positive(m.context_length) ??
    positive(m.context_window) ??
    positive(m.max_context_length) ??
    positive(m.meta?.n_ctx) ??
    positive(m.capabilities?.context)
  );
}

/** Image and video input, where the server lists the model's input modalities. */
function mediaInputsOf(m: OpenAIModel): ModelMediaInput[] | undefined {
  const inputs = strings(m.architecture?.input_modalities ?? m.capabilities?.in ?? m.meta?.llamaswap?.deployedInputModalities);
  if (!inputs) return undefined;
  return (['image', 'video'] as const).filter((input) => inputs.includes(input));
}

function maxOutputOf(m: OpenAIModel) {
  return m.owned_by === 'llama-swap' ? positive(m.meta?.llamaswap?.maxTokens) : undefined;
}

/** False for speech and other models that don't both take and return text. */
function isChatModel(m: OpenAIModel) {
  const has = (list: unknown) => !Array.isArray(list) || list.includes('text');
  return (
    has(m.architecture?.input_modalities ?? m.capabilities?.in) &&
    has(m.architecture?.output_modalities ?? m.capabilities?.out)
  );
}

type Efforts = Pick<ModelInfo, 'efforts' | 'effortsGuessed' | 'effortValues'>;

/**
 * The effort levels a server reports for a model: OpenRouter's `reasoning.supported_efforts`, the
 * AI Gateway's `reasoning_options`, llama-swap's `meta.llamaswap.reasoning` or its Anthropic-style
 * `capabilities.effort`. Undefined when it reports nothing about reasoning.
 */
function reportedEfforts(m: OpenAIModel): string[] | undefined {
  const meta = m.meta?.llamaswap?.reasoning;
  const metaInfo = typeof meta === 'object' && meta ? meta : undefined;
  const caps = m.capabilities;
  const supported =
    m.reasoning != null || metaInfo?.supported === true || caps?.thinking?.supported === true || caps?.effort?.supported === true;
  if (!supported) return undefined;
  const capLevels = caps?.effort
    ? Object.entries(caps.effort)
        .filter(([level, v]) => level !== 'supported' && (v as { supported?: unknown } | null)?.supported === true)
        .map(([level]) => level.toLowerCase())
        .sort((a, b) => LEVEL_ORDER.indexOf(a) - LEVEL_ORDER.indexOf(b))
    : undefined;
  const levels =
    strings(m.reasoning?.supported_efforts) ??
    strings(m.reasoning_options?.find((o) => o?.type === 'effort')?.values) ??
    strings(metaInfo?.efforts) ??
    capLevels ??
    [];
  // Thinking can be switched off unless the server says it is mandatory.
  const canDisable = caps?.thinking?.types?.disabled?.supported === true || m.reasoning?.mandatory === false;
  const leveled = levels.length ? levels : canDisable ? ['on'] : [];
  // An empty list: the model reasons, with nothing to choose.
  return canDisable && !leveled.some((l) => l === 'off' || l === 'none') ? ['off', ...leveled] : leveled;
}

function effortsOf(endpoint: Endpoint, m: OpenAIModel, effortParam: EffortParam): Efforts {
  if (!isChatModel(m)) return {};
  const meta = m.meta?.llamaswap;
  if (meta?.reasoning === false) return { effortsGuessed: false };
  const map = meta?.thinkingLevelMap;
  if (map && typeof map === 'object') {
    const levels = LEVEL_ORDER.filter((l) => typeof map[l] === 'string' && map[l]);
    // A template that reads enable_thinking can also switch thinking off.
    const toggles = 'enable_thinking' in (meta.compat?.chatTemplateKwargs ?? {});
    const all = toggles ? ['off', ...(levels.length ? levels : ['on'])] : levels;
    // The map's values are what the template takes for each level.
    const values = Object.fromEntries(levels.flatMap((l) => (map[l] !== l ? [[l, map[l] as string]] : [])));
    return {
      efforts: all.length ? all : undefined,
      effortsGuessed: false,
      ...(Object.keys(values).length ? { effortValues: values } : {}),
    };
  }
  const reported = reportedEfforts(m);
  if (reported) return { efforts: reported.length ? reported : undefined, effortsGuessed: false };
  if (m.supported_parameters && m.owned_by !== 'llama-swap') {
    return {
      efforts: m.supported_parameters.some((p) => p === 'reasoning' || p === 'reasoning_effort') ? ['low', 'medium', 'high'] : undefined,
      effortsGuessed: false,
    };
  }
  const guessed = guessEfforts('openai', m.id, effortParam);
  return guessed ? { efforts: guessed, effortsGuessed: true } : {};
}

function detectEffortParam(endpoint: Endpoint, models: OpenAIModel[]): EffortParam {
  if (isOpenRouter(endpoint)) return 'reasoning';
  // llama.cpp reports owned_by "llamacpp"; llama-swap in front of it adds a capabilities object.
  const llamaCpp = models.some((m) => /llama/i.test(m.owned_by ?? '') || Array.isArray(m.capabilities?.in));
  return llamaCpp ? 'chat_template_kwargs' : 'reasoning_effort';
}

/**
 * Prompt caching, where it has to be asked for. OpenRouter caches Claude only with `cache_control`,
 * which then follows the end of the chat; OpenAI's older models find a chat's cache by its key.
 */
function cacheBody(endpoint: Endpoint, model: string, cacheKey?: string) {
  if (!cacheKey) return {};
  if (isOpenRouter(endpoint) && /^~?anthropic\//.test(model)) return { cache_control: { type: 'ephemeral' } };
  return isOpenAINative(endpoint.baseUrl) ? { prompt_cache_key: cacheKey } : {};
}

function effortBody(endpoint: Endpoint, effort: string) {
  switch (endpoint.effortParam ?? detectEffortParam(endpoint, [])) {
    case 'reasoning':
      // `enabled` matters for models that only reason on request; effort picks the depth.
      if (effort === 'off' || effort === 'none') return { reasoning: { enabled: false } };
      return { reasoning: { effort, enabled: true, exclude: false } };
    case 'chat_template_kwargs':
      // Hybrid models (Qwen3, GLM, ...) toggle thinking; gpt-oss's and Qwen3.8's templates read a level.
      // A level also switches thinking on, for templates that read both.
      return {
        chat_template_kwargs:
          effort === 'on' || effort === 'off'
            ? { enable_thinking: effort === 'on' }
            : { enable_thinking: true, reasoning_effort: effort },
      };
    case 'reasoning_effort':
      return { reasoning_effort: effort === 'off' && isOpenAINative(endpoint.baseUrl) ? 'none' : effort };
  }
}

export const openai: ProviderAdapter = {
  async listModels(endpoint, apiKey) {
    const json = await getJson(joinUrl(endpoint.baseUrl, 'models'), headers(endpoint, apiKey));
    const data: OpenAIModel[] = json.data ?? [];
    const effortParam = detectEffortParam(endpoint, data);
    const models = data
      .map((m): ModelInfo => {
        const mediaInputs = mediaInputsOf(m);
        const maxOutputTokens = maxOutputOf(m);
        return {
          id: m.id,
          contextLength: contextOf(m),
          ...effortsOf(endpoint, m, effortParam),
          ...(mediaInputs ? { mediaInputs } : {}),
          ...(maxOutputTokens ? { maxOutputTokens } : {}),
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
    return { models, effortParam };
  },

  async stream({ endpoint, apiKey, model, messages, system, effort, tools, cacheKey, signal, onToken, onReasoning, onToolDraft }) {
    const maxOutput = optionsForModel(endpoint, model)?.maxOutputTokens;
    const outputField = isOpenAINative(endpoint.baseUrl) ? 'max_completion_tokens' : 'max_tokens';
    const body = {
      model,
      stream: true,
      // Token counts come in a last chunk, only when asked for.
      stream_options: { include_usage: true },
      ...(maxOutput ? { [outputField]: maxOutput } : {}),
      ...(effort ? effortBody(endpoint, effort) : {}),
      ...cacheBody(endpoint, model, cacheKey),
      ...(tools?.length
        ? {
            tools: tools.map((t) => ({
              type: 'function',
              function: { name: t.name, description: t.description, parameters: t.parameters },
            })),
          }
        : {}),
      messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages.flatMap(toOpenAI)],
    };
    const res = await request(joinUrl(endpoint.baseUrl, 'chat/completions'), {
      headers: { Accept: 'text/event-stream', ...headers(endpoint, apiKey) },
      body,
      signal,
    });
    // Tool calls stream in fragments keyed by index: the id and name first, then the arguments.
    const calls: { id?: string; name: string; args: string }[] = [];
    let usage: StreamUsage | undefined;
    let reasoningField: string | undefined;
    let finish: string | undefined;
    for await (const data of readSSE(res)) {
      if (data === '[DONE]') break;
      const json = JSON.parse(data);
      if (json.error) throw streamError(json.error);
      if (json.usage || json.timings) usage = usageOf(json);
      if (typeof json.choices?.[0]?.finish_reason === 'string') finish = json.choices[0].finish_reason;
      const delta = json.choices?.[0]?.delta;
      // Reasoning arrives as `reasoning_content` on DeepSeek/llama.cpp-style servers and as
      // `reasoning` on OpenRouter.
      const field = typeof delta?.reasoning_content === 'string' && delta.reasoning_content
        ? 'reasoning_content'
        : typeof delta?.reasoning === 'string' && delta.reasoning ? 'reasoning' : undefined;
      if (field) {
        reasoningField = field;
        onReasoning?.(delta[field]);
      }
      const text = delta?.content;
      if (text) onToken(text);
      for (const [i, tc] of ((delta?.tool_calls ?? []) as any[]).entries()) {
        // Some servers send each call whole and leave out the index.
        const index = typeof tc.index === 'number' ? tc.index : calls.length + i;
        const call = (calls[index] ??= { name: '', args: '' });
        if (tc.id) call.id = tc.id;
        if (tc.function?.name) call.name += tc.function.name;
        if (tc.function?.arguments != null) {
          call.args += typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments);
        }
        // The id is made up here when the server sends none, so the draft and the finished call share it.
        if (call.name) onToolDraft?.({ index, id: (call.id ??= `call_${uid()}`), name: call.name, args: call.args });
      }
    }
    const toolCalls: ToolCall[] = calls
      .filter((c) => c?.name)
      .map((c) => {
        let input: Record<string, unknown> = {};
        try {
          input = c.args ? JSON.parse(c.args) : {};
        } catch {
          input = { _raw: c.args };
        }
        return { id: c.id ?? `call_${uid()}`, name: c.name, input };
      });
    // "length" covers both the output cap and a full context window; the chat tells them apart.
    return { toolCalls, usage, ...(reasoningField ? { reasoningField } : {}), ...(finish === 'length' ? { truncated: 'length' as const } : {}) };
  },
};

/**
 * llama.cpp's `timings` count what it decoded and how long that took, and `cache_n` the prompt
 * tokens it reused; elsewhere `usage` has the counts, with cached tokens under OpenAI's
 * `prompt_tokens_details` or DeepSeek's `prompt_cache_hit_tokens`.
 */
function usageOf(json: any): StreamUsage {
  const t = json.timings;
  if (t && typeof t.predicted_n === 'number') {
    return {
      output: t.predicted_n,
      decodeMs: t.predicted_ms,
      ...(typeof t.cache_n === 'number' ? { input: (t.prompt_n ?? 0) + t.cache_n, cached: t.cache_n } : {}),
    };
  }
  const u = json.usage ?? {};
  return {
    output: u.completion_tokens,
    input: u.prompt_tokens,
    cached: u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens,
  };
}

const imageParts = (images: WireMessage['images']) =>
  images.map((img) => ({ type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.base64}` } }));

/**
 * A wire message as chat completions see it. Exported for the history tests, which replay
 * mixed-model histories through it.
 */
export function toOpenAI(m: WireMessage): object[] {
  if (m.role === 'tool') {
    const results = m.results ?? [];
    const images = results.flatMap((r) => r.images ?? []);
    return [
      ...results.map((r) => ({ role: 'tool', tool_call_id: r.callId, content: r.output || '(no output)' })),
      // Tool messages only take text here, so images the tools returned follow as a user turn.
      ...(images.length
        ? [{ role: 'user', content: [{ type: 'text', text: 'Images returned by the tool calls above:' }, ...imageParts(images)] }]
        : []),
    ];
  }
  if (m.toolCalls?.length) {
    return [
      {
        role: 'assistant',
        content: m.text || null,
        // A step's reasoning goes back in the field it came in, as reasoning models expect
        // while they work through tool calls. Ollama's field belongs to its own API. Servers
        // that never served the field answer it with a 400 ("Unrecognized key"), so buildWire
        // hands it only for a step this very model wrote.
        ...(m.reasoning && m.reasoning.field !== 'thinking' ? { [m.reasoning.field]: m.reasoning.text } : {}),
        tool_calls: m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.input) },
        })),
      },
    ];
  }
  const videos = (m.files ?? []).filter((file) => file.mimeType.startsWith('video/')).map((file) => ({
    type: 'video_url',
    video_url: { url: `data:${file.mimeType};base64,${file.base64}` },
  }));
  const media = [...imageParts(m.images), ...videos];
  return [{ role: m.role, content: media.length ? [...media, ...(m.text ? [{ type: 'text', text: m.text }] : [])] : m.text }];
}
