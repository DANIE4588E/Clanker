import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { engineAsync } from '@/platform/link';
import { useMemory, type Memory } from '@/store/memory';
import { useSettings, type ModelRef } from '@/store/settings';
import { quantize, rankByMeaning, type Scored } from './memoryRank';
import { canEmbed, embeddingModels, embedTexts, type EmbedUse, type Endpoint } from './providers';
import { base64FromBytes, bytesFromBase64 } from './speech/wav';
import { apiKeys, jsonFileStorage } from './storage';

/**
 * Finding memories by meaning, with an embedding model the user picks. Each device keeps its own
 * index: only the memories sync, and a device makes embeddings for those it doesn't have. Without a
 * model, or while its server can't be reached, memories are found by words alone.
 */

/** A memory's embedding, and what text it is of. */
type Entry = { t: string; v: string };

interface IndexState {
  /** The model the embeddings came from; those of two models don't compare. */
  source: string;
  entries: Record<string, Entry>;
}

// Not mirrored to the web version: searches run in the desktop app's page.
const useIndex = create<IndexState>()(
  persist((): IndexState => ({ source: '', entries: {} }), { name: 'memory-index', storage: jsonFileStorage })
);

const BATCH = 32;
const INDEX_TIMEOUT = 60_000;
/** After a failure a message doesn't wait on the server again for this long. */
const REST_MS = 2 * 60_000;
/** Embedding models read a few hundred tokens at best. */
const QUERY_CHARS = 2000;

const unpacked = new WeakMap<Entry, Int8Array>();
function vectorOf(entry: Entry) {
  let vector = unpacked.get(entry);
  if (!vector) {
    const bytes = bytesFromBase64(entry.v);
    unpacked.set(entry, (vector = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)));
  }
  return vector;
}

const packed = (vector: number[]) => {
  const q = quantize(vector);
  return base64FromBytes(new Uint8Array(q.buffer));
};

/** The embedding model picked in Settings, while its provider is still there. */
export function resolveEmbedding(endpoints: Endpoint[], ref: ModelRef | null) {
  const endpoint = ref && endpoints.find((e) => e.id === ref.endpointId && canEmbed(e.type));
  return endpoint ? { endpoint, model: ref.model } : null;
}

function picked() {
  const { endpoints, embeddingModel } = useSettings.getState();
  return resolveEmbedding(endpoints, embeddingModel);
}

const sourceOf = (p: { endpoint: Endpoint; model: string }) => `${p.endpoint.id}/${p.model}`;

/** Embeds texts, giving up after `ms` even when the server never answers. */
async function embedWithin(ms: number, endpoint: Endpoint, model: string, texts: string[], use: EmbedUse) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`The embedding model took longer than ${Math.round(ms / 1000)} seconds.`));
    }, ms);
  });
  try {
    const run = async () => {
      const apiKey = (await apiKeys.get(endpoint.id)) ?? undefined;
      return embedTexts({ endpoint, apiKey, model, texts, use, signal: controller.signal });
    };
    return await Promise.race([run(), late]);
  } finally {
    clearTimeout(timer);
  }
}

let resting = { source: '', until: 0 };
let indexing: Promise<void> | null = null;

/** Embeds the memories that have no embedding yet, or whose text changed, and drops those gone. */
function updateIndex(): Promise<void> {
  return (indexing ??= run().finally(() => (indexing = null)));

  async function run() {
    for (;;) {
      const from = picked();
      if (!from) return;
      const source = sourceOf(from);
      const { memories } = useMemory.getState();
      const known = useIndex.getState().source === source ? useIndex.getState().entries : {};
      const kept = Object.fromEntries(memories.flatMap((m) => (known[m.id]?.t === m.text ? [[m.id, known[m.id]]] : [])));
      const missing = memories.filter((m) => !kept[m.id]).slice(0, BATCH);
      if (!missing.length) {
        if (Object.keys(kept).length !== Object.keys(known).length || useIndex.getState().source !== source) {
          useIndex.setState({ source, entries: kept });
        }
        return;
      }
      const vectors = await embedWithin(INDEX_TIMEOUT, from.endpoint, from.model, missing.map((m) => m.text), 'document');
      // Another model was picked meanwhile: these are of no use to it.
      const now = picked();
      if (!now || sourceOf(now) !== source) continue;
      useIndex.setState({
        source,
        entries: { ...kept, ...Object.fromEntries(missing.map((m, i) => [m.id, { t: m.text, v: packed(vectors[i]) }])) },
      });
    }
  }
}

/** Brings the index up to date in the background. Failing is fine: the next search tries again. */
export function refreshIndex() {
  const from = picked();
  if (!from || (resting.source === sourceOf(from) && Date.now() < resting.until)) return;
  void updateIndex().catch(() => {
    resting = { source: sourceOf(from), until: Date.now() + REST_MS };
  });
}

/**
 * Memories closest in meaning to a text, best first; empty without a model or when it doesn't answer
 * within `ms`. Memories not in the index yet are left out: a search by words finds those.
 */
export async function searchByMeaning(text: string, memories: Memory[], ms: number): Promise<Scored[]> {
  const from = picked();
  if (!from || !text.trim() || !memories.length) return [];
  const source = sourceOf(from);
  if (resting.source === source && Date.now() < resting.until) return [];
  try {
    const { source: indexed, entries } = useIndex.getState();
    const known = indexed === source ? memories.filter((m) => entries[m.id]?.t === m.text) : [];
    if (!known.length) return [];
    const [query] = await embedWithin(ms, from.endpoint, from.model, [text.slice(0, QUERY_CHARS)], 'query');
    return rankByMeaning(quantize(query), known.map((m) => ({ id: m.id, vector: vectorOf(entries[m.id]) })));
  } catch {
    resting = { source, until: Date.now() + REST_MS };
    return [];
  } finally {
    refreshIndex();
  }
}

// ---- Settings ----------------------------------------------------------------------------------

/** Tries a model and, when it works, embeds every memory with it. Returns the size of its embeddings. */
export const tryEmbedding = engineAsync('memory.tryEmbedding', async (ref: ModelRef): Promise<number> => {
  const from = resolveEmbedding(useSettings.getState().endpoints, ref);
  if (!from) throw new Error('This provider no longer exists.');
  const [vector] = await embedWithin(INDEX_TIMEOUT, from.endpoint, from.model, ['Prefers metric units'], 'document');
  return vector.length;
});

/** Embeds what's missing now, for the settings screen. Returns how many memories have an embedding. */
export const buildIndex = engineAsync('memory.buildIndex', async (): Promise<number> => {
  resting = { source: '', until: 0 };
  await updateIndex();
  return Object.keys(useIndex.getState().entries).length;
});

/** The embedding models a provider lists. */
export const listEmbeddingModels = engineAsync('memory.embeddingModels', async (endpointId: string): Promise<string[]> => {
  const endpoint = useSettings.getState().endpoints.find((e) => e.id === endpointId);
  if (!endpoint) return [];
  return embeddingModels(endpoint, (await apiKeys.get(endpointId)) ?? undefined);
});
