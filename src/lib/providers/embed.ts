import { getJson, joinUrl, ProviderError, request } from './http';
import type { Endpoint, ProviderType } from './types';

/** Providers whose API can turn text into embeddings. */
export const canEmbed = (type: ProviderType) => type === 'openai' || type === 'ollama' || type === 'gemini';

const EMBEDDING_NAME = /embed|(^|[^a-z])(bge|gte|e5|minilm|jina|arctic|mxbai|nomic|voyage)([^a-z]|$)/i;
/** Whether a model reads like an embedding model; servers list them among chat models. */
export const looksLikeEmbedding = (model: string) => EMBEDDING_NAME.test(model) && !/rerank/i.test(model);

/** What the text is for. Some models are trained to be told, and match worse when they aren't. */
export type EmbedUse = 'query' | 'document';

/** Gemini models told what the text is for by a field of the request. */
const GEMINI_TASK_TYPE = /gemini-embedding-(001|exp)|text-embedding-00|^(models\/)?embedding-001/i;

const TASK = "Given a user's message, retrieve facts about the user that bear on it";

function prepared(model: string, text: string, use: EmbedUse) {
  if (/nomic-embed-text/i.test(model)) return `search_${use}: ${text}`;
  if (/(^|[^a-z])e5([^a-z0-9]|$)/i.test(model)) return `${use === 'query' ? 'query' : 'passage'}: ${text}`;
  if (/qwen3-embedding/i.test(model)) return use === 'query' ? `Instruct: ${TASK}\nQuery: ${text}` : text;
  // Gemini's models after the first are told in the text too, and don't take a task type.
  if (/embedding-?gemma/i.test(model) || (/gemini-embedding/i.test(model) && !GEMINI_TASK_TYPE.test(model))) return use === 'query' ? `task: search result | query: ${text}` : `title: none | text: ${text}`;
  return text;
}

const bearer = (endpoint: Endpoint, apiKey?: string) => ({ ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}), ...endpoint.headers });
const google = (endpoint: Endpoint, apiKey?: string) => ({ ...(apiKey ? { 'x-goog-api-key': apiKey } : {}), ...endpoint.headers });

export type EmbedOptions = { endpoint: Endpoint; apiKey?: string; model: string; texts: string[]; use: EmbedUse; signal?: AbortSignal };

/** The embedding of each text, in order. */
export async function embed({ endpoint, apiKey, model, texts, use, signal }: EmbedOptions): Promise<number[][]> {
  const input = texts.map((t) => prepared(model, t, use));
  let vectors: unknown[];
  if (endpoint.type === 'ollama') {
    const res = await request(joinUrl(endpoint.baseUrl, 'api/embed'), { headers: bearer(endpoint, apiKey), body: { model, input }, signal });
    vectors = (await res.json()).embeddings ?? [];
  } else if (endpoint.type === 'gemini') {
    const id = model.replace(/^models\//, '');
    const res = await request(joinUrl(endpoint.baseUrl, `v1beta/models/${encodeURIComponent(id)}:batchEmbedContents`), {
      headers: google(endpoint, apiKey),
      body: {
        requests: input.map((text) => ({
          model: `models/${id}`,
          content: { parts: [{ text }] },
          ...(GEMINI_TASK_TYPE.test(id) ? { taskType: use === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT' } : {}),
        })),
      },
      signal,
    });
    vectors = ((await res.json()).embeddings ?? []).map((e: { values?: unknown }) => e?.values);
  } else if (endpoint.type === 'openai') {
    const res = await request(joinUrl(endpoint.baseUrl, 'embeddings'), {
      headers: bearer(endpoint, apiKey),
      body: { model, input, encoding_format: 'float' },
      signal,
    });
    const data: { index?: number; embedding?: unknown }[] = (await res.json()).data ?? [];
    vectors = data.map((d, i) => ({ at: d.index ?? i, v: d.embedding })).sort((a, b) => a.at - b.at).map((d) => d.v);
  } else {
    throw new ProviderError('This provider has no embeddings.');
  }
  const ok = vectors.length === texts.length && vectors.every((v) => Array.isArray(v) && v.length > 0 && v.every((n) => typeof n === 'number'));
  if (!ok) throw new ProviderError(`${model} didn’t return embeddings. Check that it is an embedding model and that the server has embeddings turned on.`);
  return vectors as number[][];
}

/** Gemini's embedding models, which its list of chat models leaves out. */
export async function geminiEmbeddingModels(endpoint: Endpoint, apiKey?: string): Promise<string[]> {
  const json = await getJson(joinUrl(endpoint.baseUrl, 'v1beta/models?pageSize=1000'), google(endpoint, apiKey));
  return ((json.models ?? []) as { name: string; supportedGenerationMethods?: string[] }[])
    .filter((m) => m.supportedGenerationMethods?.some((method) => /embed/i.test(method)))
    .map((m) => m.name.replace(/^models\//, ''));
}
