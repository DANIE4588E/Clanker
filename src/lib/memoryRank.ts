/**
 * Which memories a chat is shown: the ones that go in every prompt, and how the rest are found by
 * words and by meaning. Imports nothing but types, so the tests can run it on its own.
 */
import type { Memory } from '@/store/memory';

/**
 * How much memory goes in every chat's system prompt. While all of a pool fits, all of it does;
 * past that, only the memories meant for every chat, and the rest are found when they bear on a message.
 */
export const PROMPT_CHARS = 6000;

// How the user wants to be answered or worked with, going by its wording: such a memory rarely
// resembles the message it applies to, so a search would miss it.
const STANDING =
  /\b(prefers?|always|never|expects?|dislikes?|hates?)\b|\b(does not|doesn['’]t|do not|don['’]t) (want|like)\b|\b(wants?|asked|asks|told) (the assistant|the agent|it) to\b|\b(wants?|likes?) (the )?(answers?|replies|explanations?|responses)\b|\blikes? to\b|['’]s name\b|\bname is\b|\bquiz(zed|zes)\b.*\bwants?\b|\bwhen (they|the user|asked)\b|\bcommunicat(es|ion)\b|\bbeginner\b/i;

/** Whether a memory is meant for every chat: as the user or a model set it, or else by its wording. */
export const isAlways = (m: Pick<Memory, 'text' | 'always'>) => m.always ?? STANDING.test(m.text);

const charsOf = (memories: Memory[]) => memories.reduce((n, m) => n + m.text.length, 0);

/** The memories of a pool that go in the system prompt, in the order they were saved. */
export function promptMemories(pool: Memory[]): Memory[] {
  if (charsOf(pool) <= PROMPT_CHARS) return pool;
  // What was set by hand goes before what only reads like a preference, and newer before older.
  const wanted = pool
    .filter(isAlways)
    .sort((a, b) => Number(b.always === true) - Number(a.always === true) || b.updatedAt - a.updatedAt);
  const taken = new Set<string>();
  let used = 0;
  for (const m of wanted) {
    if (used + m.text.length > PROMPT_CHARS) continue;
    used += m.text.length;
    taken.add(m.id);
  }
  return pool.filter((m) => taken.has(m.id));
}

// ---- by words --------------------------------------------------------------------------------

const STOPWORDS = new Set(
  (
    'a about after all also am an and any are as at be because been before being but by can cannot could did do does doing done down each few for from ' +
    'get gets getting go going got had has have having he her here hers him his how i if in into is it its just know let like ll make may me might more most my need no nor not now ' +
    'of off ok okay on once only or other our out over own please re really same say see she should so some such than thank thanks that the their them then there these they thing things this those through to too ' +
    'up us use used uses user using ve very want wants was way we well were what when where which while who whom why will with would yes yeah you your yours ' +
    'hi hello hey'
  ).split(' ')
);

/** Word endings that don't change what a word is about, so "builds", "building" and "build" are one. */
function stem(word: string) {
  if (/\d/.test(word)) return word.replace(/(\d)s$/, '$1');
  if (word.length < 5) return word.length === 4 ? word.replace(/([^s])s$/, '$1') : word;
  const cut = /ies$/.test(word) ? word.replace(/ies$/, 'y') : /(?:ing|ed|es)$/.test(word) ? word.replace(/(?:ing|ed|es)$/, '') : word.replace(/([^s])s$/, '$1');
  const base = cut.length >= 3 ? cut : word;
  return base.replace(/e$/, '').replace(/([bdglmnprt])\1$/, '$1');
}

/** The words of a text worth matching. Scripts written without spaces go by pairs of characters. */
export function terms(text: string): string[] {
  const out: string[] = [];
  for (const word of text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
    if (/[\u3040-\u30ff\u3400-\u9fff]/.test(word)) {
      const chars = [...word];
      if (chars.length === 1) out.push(word);
      for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i] + chars[i + 1]);
    } else if (!STOPWORDS.has(word) && (word.length > 1 || /\d/.test(word))) {
      out.push(stem(word));
    }
  }
  return out;
}

export type Scored = { id: string; score: number };

const K1 = 1.2;
const B = 0.5;

/** In strict mode, a word in more than this share of the memories tells none of them apart. */
const COMMON = 0.25;

/**
 * Memories sharing words with `query`, best first (BM25: rarer words count for more). `strict` goes
 * by words that few of the memories have, for memories shown without anyone asking.
 */
export function rankByWords(query: string, memories: Pick<Memory, 'id' | 'text'>[], strict = false): Scored[] {
  const wanted = new Set(terms(query));
  if (!wanted.size || !memories.length) return [];
  const docs = memories.map((m) => ({ id: m.id, words: terms(m.text) }));
  const average = docs.reduce((n, d) => n + d.words.length, 0) / docs.length || 1;
  const holding = new Map<string, number>();
  for (const d of docs) for (const w of new Set(d.words)) if (wanted.has(w)) holding.set(w, (holding.get(w) ?? 0) + 1);
  if (strict) for (const [w, n] of holding) if (n > Math.max(2, docs.length * COMMON)) wanted.delete(w);
  const out: Scored[] = [];
  for (const d of docs) {
    const counts = new Map<string, number>();
    for (const w of d.words) if (wanted.has(w)) counts.set(w, (counts.get(w) ?? 0) + 1);
    let score = 0;
    for (const [w, n] of counts) {
      const df = holding.get(w)!;
      const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
      score += (idf * n * (K1 + 1)) / (n + K1 * (1 - B + (B * d.words.length) / average));
    }
    if (score > 0) out.push({ id: d.id, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** How much two texts say the same in the same words, 0 to 1. */
export function overlap(a: string, b: string) {
  const x = new Set(terms(a));
  const y = new Set(terms(b));
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / (x.size + y.size - shared);
}

// ---- by meaning ------------------------------------------------------------------------------

/** An embedding as whole numbers from -127 to 127: a quarter of the space, and as good for ranking. */
export function quantize(vector: ArrayLike<number>): Int8Array {
  let max = 0;
  for (let i = 0; i < vector.length; i++) max = Math.max(max, Math.abs(vector[i]));
  const out = new Int8Array(vector.length);
  if (max > 0) for (let i = 0; i < vector.length; i++) out[i] = Math.round((vector[i] / max) * 127);
  return out;
}

export function cosine(a: Int8Array, b: Int8Array) {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let x = 0;
  let y = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    x += a[i] * a[i];
    y += b[i] * b[i];
  }
  return x && y ? dot / Math.sqrt(x * y) : 0;
}

/**
 * Memories closest in meaning to `query`, best first. The score is how far each stands out from the
 * others, in standard deviations: what counts as a close cosine differs a lot between models.
 */
export function rankByMeaning(query: Int8Array, vectors: { id: string; vector: Int8Array }[]): Scored[] {
  const scored = vectors.filter((v) => v.vector.length === query.length).map((v) => ({ id: v.id, score: cosine(query, v.vector) }));
  if (!scored.length) return [];
  const mean = scored.reduce((n, s) => n + s.score, 0) / scored.length;
  const deviation = Math.sqrt(scored.reduce((n, s) => n + (s.score - mean) ** 2, 0) / scored.length);
  return scored.map((s) => ({ id: s.id, score: deviation > 1e-6 ? (s.score - mean) / deviation : 0 })).sort((a, b) => b.score - a.score);
}

// ---- both ------------------------------------------------------------------------------------

const RRF = 60;
/** A match on words this far below the best one is only a shared common word. */
const WORDS_SHARE = 0.35;
/** How far a memory must stand out from the rest to count as close in meaning, in standard deviations. */
const STANDS_OUT = 1.5;

/**
 * Both rankings as one list of ids, best first, by place rather than score since the scores don't
 * compare. `strict` leaves out weak matches, for memories shown without anyone asking.
 */
export function fuse(words: Scored[], meaning: Scored[], strict: boolean): string[] {
  const best = words[0]?.score ?? 0;
  const lists = [
    strict ? words.filter((s) => s.score >= best * WORDS_SHARE) : words,
    meaning.filter((s) => s.score >= (strict ? STANDS_OUT : 0)),
  ];
  const total = new Map<string, number>();
  for (const list of lists) list.forEach((s, i) => total.set(s.id, (total.get(s.id) ?? 0) + 1 / (RRF + i)));
  return [...total].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}
