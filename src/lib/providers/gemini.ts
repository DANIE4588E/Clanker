import { guessEfforts, isTopEffort } from './effort';
import { optionsForModel } from './modelOptions';
import { getJson, joinUrl, readSSE, request, streamError } from './http';
import { uid } from '../storage';
import type { Endpoint, ProviderAdapter, StreamUsage, ToolCall, WireMessage } from './types';

function headers(endpoint: Endpoint, apiKey?: string) {
  return { ...(apiKey ? { 'x-goog-api-key': apiKey } : {}), ...endpoint.headers };
}

type GeminiModel = { name: string; supportedGenerationMethods?: string[]; thinking?: boolean; inputTokenLimit?: number };

// Gemini 2.x takes a thinking token budget; later models take a named thinking level.
const THINKING_BUDGETS: Record<string, number> = { none: 0, minimal: 512, low: 1024, medium: 8192, high: 24576 };
/** The hardest budget the app asks of a Gemini 2.x model: what it asks for its top level. */
const MAX_THINKING_BUDGET = Math.max(...Object.values(THINKING_BUDGETS));

export function thinkingConfig(model: string, effort: string, levels?: string[]) {
  const top = isTopEffort(levels, effort);
  const config = !/gemini-2\./.test(model)
    ? { thinkingLevel: effort }
    // The top of the model's range gets the biggest budget whatever it is called.
    : { thinkingBudget: effort === 'off' ? 0 : top ? MAX_THINKING_BUDGET : (THINKING_BUDGETS[effort] ?? -1) };
  // Thought summaries are withheld unless asked for; without this the panel would stay empty.
  // REST takes camelCase here, unlike the snake_case inline_data elsewhere in this body.
  return { ...config, includeThoughts: true };
}

export const gemini: ProviderAdapter = {
  async listModels(endpoint, apiKey) {
    const json = await getJson(joinUrl(endpoint.baseUrl, 'v1beta/models?pageSize=1000'), headers(endpoint, apiKey));
    const models = ((json.models ?? []) as GeminiModel[])
      .filter((m) => m.supportedGenerationMethods?.includes('generateContent') ?? true)
      .map((m) => {
        const id = m.name.replace(/^models\//, '');
        return {
          id,
          efforts: m.thinking ? (guessEfforts('gemini', id) ?? ['low', 'medium', 'high']) : undefined,
          contextLength: m.inputTokenLimit,
        };
      });
    return { models };
  },

  async stream({ endpoint, apiKey, model, messages, system, effort, tools, signal, onToken, onReasoning, onToolDraft }) {
    const maxOutput = optionsForModel(endpoint, model)?.maxOutputTokens;
    const body = {
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      ...(effort || maxOutput ? { generationConfig: {
        ...(effort ? { thinkingConfig: thinkingConfig(model, effort, endpoint.efforts?.[model]) } : {}),
        ...(maxOutput ? { maxOutputTokens: maxOutput } : {}),
      } } : {}),
      ...(tools?.length
        ? {
            tools: [
              {
                functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.geminiParameters ?? t.parameters })),
              },
            ],
          }
        : {}),
      contents: messages.map(toGemini),
    };
    const url = joinUrl(endpoint.baseUrl, `v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`);
    const res = await request(url, {
      headers: { Accept: 'text/event-stream', ...headers(endpoint, apiKey) },
      body,
      signal,
    });
    const toolCalls: ToolCall[] = [];
    let usage: StreamUsage | undefined;
    let truncated = false;
    for await (const data of readSSE(res)) {
      const json = JSON.parse(data);
      if (json.error) throw streamError(json.error);
      // Gemini refuses a prompt over the window outright, so this is always the output cap.
      if (json.candidates?.[0]?.finishReason === 'MAX_TOKENS') truncated = true;
      // Every chunk carries the counts so far; the last one has the totals.
      const u = json.usageMetadata;
      if (u) {
        usage = {
          output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
          input: u.promptTokenCount,
          cached: u.cachedContentTokenCount ?? 0,
        };
      }
      for (const part of json.candidates?.[0]?.content?.parts ?? []) {
        if (part.functionCall) {
          const call = {
            id: part.functionCall.id ?? `call_${uid()}`,
            name: part.functionCall.name,
            input: part.functionCall.args ?? {},
            signature: part.thoughtSignature,
          };
          // Calls arrive whole, but the rest of the response may still be streaming.
          onToolDraft?.({ index: toolCalls.length, id: call.id, name: call.name, args: JSON.stringify(call.input) });
          toolCalls.push(call);
        }
        if (!part.text) continue;
        // Thought summaries from thinking models stream with `thought: true`.
        if (part.thought) onReasoning?.(part.text);
        else onToken(part.text);
      }
    }
    return { toolCalls, usage, ...(truncated ? { truncated: 'output' as const } : {}) };
  },
};

/**
 * A wire message as Gemini sees it. Exported for the history tests, which replay mixed-model
 * histories through it.
 */
export function toGemini(m: WireMessage) {
  if (m.role === 'tool') {
    const results = m.results ?? [];
    return {
      role: 'user',
      parts: [
        ...results.map((r) => ({
          functionResponse: { name: r.name, response: r.isError ? { error: r.output } : { output: r.output } },
        })),
        ...results.flatMap((r) => (r.images ?? []).map((img) => ({ inline_data: { mime_type: img.mimeType, data: img.base64 } }))),
      ],
    };
  }
  return {
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [
      ...m.images.map((img) => ({ inline_data: { mime_type: img.mimeType, data: img.base64 } })),
      ...(m.files ?? []).map((file) => ({ inline_data: { mime_type: file.mimeType, data: file.base64 } })),
      ...(m.text ? [{ text: m.text }] : []),
      // Every replayed function call has to carry the signature this model signed it with: Gemini 3
      // answers one without it with a 400, whatever the thinking setting. buildWire keeps the
      // signature only for a step the asking model wrote (ToolPart.signature) and hands another
      // model's step over as text, so a call it never signed doesn't arrive here as a call.
      ...(m.toolCalls ?? []).map((c) => ({
        functionCall: { name: c.name, args: c.input },
        ...(c.signature ? { thoughtSignature: c.signature } : {}),
      })),
    ],
  };
}
