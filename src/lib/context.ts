import { messageText, useChats, type CompressionBlock, type ContextNote, type Conversation, type Message } from '@/store/chats';
import type { ProviderType, ToolPart, WireImage, WireMessage } from './providers';
import { describeCall } from './tools/describe';

/**
 * The history as the model sees it is a list of units: each user message, each step of an
 * assistant reply (its text plus one response's tool calls and their results), and each
 * assistant closing text. User messages and steps get refs (m1, m2, ...) shown to the model so it
 * can compress ranges of them; refs count every such unit since the start of the chat, compressed
 * or not, so they never shift. Closing texts carry no tag and go with the range around them.
 */
export type Unit = {
  key: string;
  ref: number | null;
  kind: 'user' | 'step' | 'text';
  message: Message;
  text: string;
  calls: ToolPart[];
  /** On a step: the model's reasoning before its calls, sent back with them where the API takes it. */
  reasoning?: { field: string; text: string };
  tokens: number;
};

// Rough token costs; good enough to steer compression, not to bill.
export const CHARS_PER_TOKEN = 4;
const IMAGE_TOKENS = 1500;

// APIs reject an image whose long side is over 200 times its short side, and then the whole request
// fails. Such an image (a sprite strip, a screenshot of a collapsed view) is described in text instead.
const MAX_ASPECT = 200;

/** Why an image can't be sent, or null when it can (also when its size isn't known). */
function unsendable(img: { width?: number; height?: number }) {
  const { width: w, height: h } = img;
  if (w == null || h == null) return null;
  if (w < 1 || h < 1 || Math.max(w, h) / Math.min(w, h) > MAX_ASPECT) {
    return `An image of ${w}×${h} px is not shown: models only take pictures at most ${MAX_ASPECT} times longer than they are wide.`;
  }
  return null;
}

// Providers that take binary non-image attachments inline (PDFs and the like).
const BINARY_FILE_PROVIDERS: ProviderType[] = ['anthropic', 'gemini', 'claude', 'antigravity'];

/**
 * Providers that answer a replayed tool call only when it carries a token only their own model
 * signs — Gemini 3 rejects a `functionCall` without the `thoughtSignature` it was sent with, with a
 * 400, whatever the thinking setting. A call another model made has no such token to give back, so
 * those steps go over as plain text instead of as calls and results.
 */
const REPLAY_SIGNED_CALLS: ProviderType[] = ['gemini', 'antigravity'];

/**
 * Providers that read a tool id as `[a-zA-Z0-9_-]` only and answer anything else with a 400. Ids
 * handed out by other APIs happily carry `:` and `#` (`functions.read_file:0` and the like), so a
 * call replayed from one of them has to arrive rewritten.
 */
const PLAIN_ID_PROVIDERS: ProviderType[] = ['anthropic', 'claude'];
const PLAIN_ID = /^[a-zA-Z0-9_-]{1,256}$/;

/**
 * The ids of a step's calls as the API being asked can carry them. Anthropic reads a tool id as
 * `[a-zA-Z0-9_-]` only and answers a `:`, a `#` or a `.` in one with a 400, and ids handed out by
 * other APIs carry plenty of all three. An id that already fits goes out untouched, so a model's own
 * history keeps the bytes it was given. The mapping lasts for the whole request: one stored id keeps
 * one replacement wherever it is repeated (a call and its result alike), two ids that differ only in
 * punctuation stay apart, and no rewrite lands on an id the request still has to send.
 */
function idsFor(provider: ProviderType, everyId: string[]) {
  const plain = PLAIN_ID_PROVIDERS.includes(provider);
  const sent = new Map<string, string>();
  const taken = new Set(plain ? everyId.filter((id) => PLAIN_ID.test(id)) : []);
  return (id: string) => {
    const known = sent.get(id);
    if (known) return known;
    let safe = id;
    if (plain && !PLAIN_ID.test(id)) {
      const base = id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 256);
      safe = base;
      for (let n = 1; taken.has(safe); n++) safe = `${base.slice(0, 250)}_${n}`;
    }
    sent.set(id, safe);
    if (plain) taken.add(safe);
    return safe;
  };
}
const VIDEO_MIME_BY_EXTENSION = new Map([
  ['mp4', 'video/mp4'], ['mov', 'video/quicktime'], ['webm', 'video/webm'], ['mpeg', 'video/mpeg'], ['mpg', 'video/mpeg'],
]);

export const tokensOf = (s: string) => Math.ceil(s.length / CHARS_PER_TOKEN);

export function formatTokens(n: number) {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(2)}M`;
  return n < 1000 ? `${n}` : `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}K`;
}

/** Reads a token count like "32000", "32,000", "128K" or "1.5M"; null if it isn't one. */
export function parseTokens(text: string) {
  const match = /^(\d+(?:\.\d+)?)([km]?)$/i.exec(text.replace(/[\s,_]/g, ''));
  if (!match) return null;
  const scale = { '': 1, k: 1000, m: 1_000_000 }[match[2].toLowerCase() as '' | 'k' | 'm'];
  const n = Math.round(parseFloat(match[1]) * scale);
  return n > 0 ? n : null;
}

const refName = (ref: number) => `m${ref}`;

/** Messages that go to the model: finished ones, plus the reply being written. */
export function historyOf(conversation: Conversation, replyId?: string) {
  return conversation.messages.filter((m) => m.status === 'done' || m.id === replyId);
}

// A model reads a video by the second, not by the byte: about 300 tokens a second, at the ~2.5 Mbit/s of
// a screen recording or a shared clip. Other binaries are read as documents.
const bytesPerToken = (mimeType: string) => (mimeType.startsWith('video/') ? 1000 : 50);

function userTokens(m: Message, text: string) {
  let n = tokensOf(text);
  for (const p of m.content) {
    if (p.type === 'text' && p.context) n += tokensOf(p.context);
    else if (p.type === 'image') n += IMAGE_TOKENS;
    else if (p.type === 'file') n += p.text != null ? tokensOf(p.text) : Math.max(1000, Math.round((p.size ?? 0) / bytesPerToken(p.mimeType)));
  }
  return n;
}

// The history is counted again for the context meter and at every step of a reply, and a long one
// holds hundreds of calls whose input (often a whole written file) would be serialized each time.
// Parts are replaced rather than changed, so each call's count holds for as long as it does.
const callTokenCache = new WeakMap<ToolPart, number>();

function callTokens(c: ToolPart) {
  let n = callTokenCache.get(c);
  if (n == null) {
    n = tokensOf(JSON.stringify(c.input)) + tokensOf(c.output ?? '') + (c.images?.length ?? 0) * IMAGE_TOKENS + 20;
    callTokenCache.set(c, n);
  }
  return n;
}

function stepTokens(text: string, calls: ToolPart[], reasoning: string) {
  let n = tokensOf(text) + tokensOf(reasoning);
  for (const c of calls) n += callTokens(c);
  return n;
}

// Only historyUnits shares immutable units. Other callers of unitsOf can still build fresh units.
// References depend on preceding steps, so a fork or deletion can invalidate even an unchanged message.
const messageUnits = new WeakMap<Message, { start: number; end: number; units: Unit[] }>();

export function unitsOf(messages: Message[]): Unit[] {
  return collectUnits(messages, false);
}

function collectUnits(messages: Message[], shared: boolean): Unit[] {
  const units: Unit[] = [];
  let ref = 0;
  for (const m of messages) {
    const cached = shared && messageUnits.get(m);
    if (cached && cached.start === ref) {
      for (const unit of cached.units) units.push(unit);
      ref = cached.end;
      continue;
    }
    const start = ref;
    const offset = units.length;
    if (m.role === 'user') {
      const text = messageText(m);
      units.push({ key: m.id, ref: ++ref, kind: 'user', message: m, text, calls: [], tokens: userTokens(m, text) });
    } else {
      let text = '';
      let calls: ToolPart[] = [];
      let thoughts: string[] = [];
      let texts = 0;
      const end = () => {
        if (calls.length) {
          const key = `${m.id}:${calls[0].step ?? calls[0].id}`;
          // Only reasoning that came in a message field goes back, and in that field.
          const field = calls[0].reasoningField;
          const reasoning = field ? thoughts.join('\n') : '';
          units.push({
            key, ref: ++ref, kind: 'step', message: m, text, calls,
            ...(field && reasoning ? { reasoning: { field, text: reasoning } } : {}),
            tokens: stepTokens(text, calls, reasoning),
          });
        } else if (text) {
          units.push({ key: `${m.id}:t${texts++}`, ref: null, kind: 'text', message: m, text, calls: [], tokens: tokensOf(text) });
        }
        text = '';
        calls = [];
        thoughts = [];
      };
      for (const part of m.content) {
        if (part.type === 'thought') {
          if (calls.length) end();
          if (part.text.trim()) thoughts.push(part.text);
        } else if (part.type === 'text') {
          if (calls.length) end();
          text += part.text;
        } else if (part.type === 'tool') {
          if (calls.length && (calls[0].step ?? calls[0].id) !== (part.step ?? part.id)) end();
          calls.push(part);
        }
      }
      end();
    }
    if (shared && m.status === 'done') messageUnits.set(m, { start, end: ref, units: units.slice(offset) });
  }
  return units;
}

// Each step of a reply reads the history's units several times (compression, the context note, the
// request, the meter) while the messages stay the same. Messages are replaced rather than changed,
// so units made from the same list hold until it changes.
const unitCache = new WeakMap<Message[], Map<string, Unit[]>>();

/**
 * unitsOf(historyOf(conversation, replyId)), made once per version of the chat's messages. The
 * units are shared, so they mustn't be changed.
 */
export function historyUnits(conversation: Conversation, replyId?: string): Unit[] {
  let byReply = unitCache.get(conversation.messages);
  if (!byReply) unitCache.set(conversation.messages, (byReply = new Map()));
  const key = replyId ?? '';
  let units = byReply.get(key);
  if (!units) byReply.set(key, (units = collectUnits(historyOf(conversation, replyId), true)));
  return units;
}

/** Blocks whose ends still exist, as unit index ranges, in order and without overlaps. */
function applied(units: Unit[], blocks: CompressionBlock[]) {
  const out: { block: CompressionBlock; start: number; end: number }[] = [];
  if (!blocks.length) return out;
  const index = new Map<string, number>();
  for (let i = 0; i < units.length; i++) index.set(units[i].key, i);
  for (const block of blocks) {
    const start = index.get(block.start);
    const end = index.get(block.end);
    if (start == null || end == null || start > end) continue;
    out.push({ block, start, end });
  }
  out.sort((a, b) => a.start - b.start);
  return out.filter((r, i) => i === 0 || r.start > out[i - 1].end);
}

/** Keys of the units inside compressed blocks: the model no longer sees them or their notes. */
export function compressedKeys(units: Unit[], blocks: CompressionBlock[]) {
  const keys = new Set<string>();
  for (const r of applied(units, blocks)) for (let i = r.start; i <= r.end; i++) keys.add(units[i].key);
  return keys;
}

function rangeLabel(units: Unit[], start: number, end: number) {
  const refs = units.slice(start, end + 1).flatMap((u) => (u.ref ? [u.ref] : []));
  if (!refs.length) return '';
  const first = refName(refs[0]);
  const last = refName(refs[refs.length - 1]);
  return first === last ? first : `${first}–${last}`;
}

function summaryText(block: CompressionBlock, label: string) {
  return `<compressed id="${block.id}" refs="${label}">\n${block.summary}\n</compressed>`;
}

// ---- building the request --------------------------------------------------------------------

type WireOptions = {
  endpointType: ProviderType;
  mediaInputs?: { image: boolean; video: boolean };
  /** Without tools, calls are folded into text: APIs reject tool turns when no tools are offered. */
  withTools: boolean;
  /** Tags units with their refs so the model can compress them. */
  tagged: boolean;
  /** Context notes by unit key, sent after their unit. */
  notes?: Record<string, ContextNote>;
  /** True for the newest step: computer screenshots from older steps are left out to save tokens. */
  latest?: boolean;
  /**
   * Who is asking, as `JSON.stringify([endpoint.id, model])` — the same string chat.ts tags on every
   * call the model makes (`ToolPart.orchestratorSource`). A step that didn't come from this exact
   * endpoint and model keeps none of what only its own API can read (Anthropic thinking blocks,
   * Gemini thought signatures, reasoning text): see fromAnotherModel. History and caller both
   * untagged — a chat from before calls were tagged — goes over as it stands.
   */
  orchestratorSource?: string;
  readBase64: (file: string) => Promise<string | null>;
  attachmentPath?: (file: string) => string | undefined;
};

/**
 * Whether a step's calls came from a model other than the one being asked now, judged by the source
 * string on the calls against `WireOptions.orchestratorSource`:
 * - both tagged: another model's when the strings differ;
 * - only one side tagged: also another model's. A chat that switched back to a single model, or a
 *   side chat reading a mixed history, must not be handed private reasoning it never wrote just
 *   because one half of the history predates tagging;
 * - neither tagged: history written before calls were tagged, treated as the asker's own.
 */
function fromAnotherModel(unit: Unit, opts: WireOptions) {
  const sources = new Set(unit.calls.map((c) => c.orchestratorSource).filter(Boolean));
  if (!opts.orchestratorSource) return sources.size > 0;
  if (!sources.size) return true;
  return !(sources.size === 1 && sources.has(opts.orchestratorSource));
}

async function userToWire(unit: Unit, opts: WireOptions): Promise<WireMessage> {
  const message = unit.message;
  const images: WireMessage['images'] = [];
  const files: NonNullable<WireMessage['files']> = [];
  let text = unit.text;
  for (const part of message.content) {
    // What the message's @mentions and /commands point at, worked out when it was sent.
    if (part.type === 'text' && part.context) text += `

${part.context}`;
    else if (part.type === 'image') {
      const skip = opts.mediaInputs?.image === false ? null : unsendable(part);
      if (skip) text += `\n\n[${skip}]`;
      const base64 = opts.mediaInputs?.image === false || skip ? null : await opts.readBase64(part.file);
      // A missing attachment file sends the text alone rather than failing the request.
      if (base64) images.push({ base64, mimeType: part.mimeType });
      if (part.path) text += `\n\n[Attached image saved in the workspace as "${part.path}".]`;
      else {
        const path = opts.attachmentPath?.(part.file);
        if (path) text += `\n\n[Attached image (chat-only, read with read_file at "${path}").]`;
        else if (opts.mediaInputs?.image === false) text += '\n\n[Image input is disabled for this model.]';
      }
    } else if (part.type === 'file') {
      const path = !part.path && part.file && opts.attachmentPath?.(part.file);
      const saved = part.path ? ` (saved in the workspace as "${part.path}")` : path ? ` (chat-only, read with read_file at "${path}")` : '';
      if (part.text != null) {
        // Text-like file: inline it so every provider can read it.
        text += `\n\nAttached file "${part.name}"${saved}:\n\n${part.text}`;
      } else if (part.file) {
        const extension = part.name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() ?? '';
        const mimeType = part.mimeType === 'application/octet-stream'
          ? VIDEO_MIME_BY_EXTENSION.get(extension) ?? part.mimeType
          : part.mimeType;
        const isVideo = mimeType.startsWith('video/');
        const inline = isVideo && opts.mediaInputs ? opts.mediaInputs.video : BINARY_FILE_PROVIDERS.includes(opts.endpointType);
        const base64 = inline ? await opts.readBase64(part.file) : null;
        if (inline && !base64) {
          text += `\n\n[Attached file "${part.name}" is no longer available.]`;
        } else if (base64) {
          files.push({ name: part.name, mimeType, base64 });
          if (saved) text += `\n\n[Attached file "${part.name}"${saved}.]`;
        } else if (path) {
          text += `\n\n[Attached ${mimeType} file "${part.name}"${saved}.]`;
        } else if (saved) {
          text += `\n\n[Attached ${mimeType} file "${part.name}"${saved}. Open it with read_file or a script.]`;
        } else {
          text += `\n\n[Attached ${mimeType} file "${part.name}" — this model cannot receive it directly.]`;
        }
      }
    }
  }
  if (opts.tagged && unit.ref) text = `[${refName(unit.ref)} · ~${formatTokens(unit.tokens)} tokens]\n${text}`;
  const note = opts.notes?.[unit.key];
  if (note) text += `\n\n${note.text}`;
  return { role: 'user', text, images, ...(files.length ? { files } : {}) };
}

async function stepToWire(unit: Unit, opts: WireOptions, idOf: (id: string) => string): Promise<WireMessage[]> {
  const { text, calls } = unit;
  if (!opts.withTools) {
    const summary = calls.map((c) => `[${c.name} ${JSON.stringify(c.input).slice(0, 300)} → ${(c.output ?? '').slice(0, 1500)}]`);
    return [{ role: 'assistant', text: [text, ...summary].filter(Boolean).join('\n\n'), images: [] }];
  }
  // The step's ref tag leads its results and its context note closes them, as the model saw them.
  const tag = opts.tagged && unit.ref ? `[${refName(unit.ref)} · ~${formatTokens(unit.tokens)} tokens]\n` : '';
  const note = opts.notes?.[unit.key];
  // Whether this step is the asking model's own work. Another model's thinking blocks, thought
  // signatures and reasoning are private to the API that made them, and stay out of the request.
  const own = !fromAnotherModel(unit, opts);
  const results = await Promise.all(
    calls.map(async (c) => {
      const images: WireImage[] = [];
      const skipped: string[] = [];
      // Computer-use screenshots are views of a screen that kept changing: only the newest step
      // keeps them; older ones stay as text placeholders so the context doesn't fill with stale
      // pictures of the desktop.
      const computerShot = c.name.startsWith('computer_') && !opts.latest;
      for (const img of opts.mediaInputs?.image === false ? [] : c.images ?? []) {
        if (computerShot) {
          skipped.push('[screenshot from an earlier step omitted]');
          continue;
        }
        const skip = unsendable(img);
        if (skip) {
          skipped.push(`[${skip}]`);
          continue;
        }
        const base64 = await opts.readBase64(img.file);
        if (base64) images.push({ base64, mimeType: img.mimeType });
      }
      const output = [c.output ?? '', ...skipped].filter(Boolean).join('\n\n');
      return { callId: idOf(c.id), name: c.name, output, isError: c.status === 'error', images };
    })
  );
  // Another model's step replayed where every replayed call needs the signing token only the model
  // that made it can give: the calls and their outputs still go over, as text. Nothing is dropped —
  // the turn just isn't offered back as a call the new model has no signature for. The tag and the
  // note keep their places around the results, as below.
  if (!own && REPLAY_SIGNED_CALLS.includes(opts.endpointType)) {
    const answers = results.map((r) => `[Result of ${r.name}${r.isError ? ' (failed)' : ''}]\n${r.output}`).join('\n\n');
    return [
      {
        role: 'assistant',
        text: [text, ...calls.map((c) => `[Called ${c.name}: ${JSON.stringify(c.input)}]`)].filter(Boolean).join('\n\n'),
        images: [],
      },
      {
        role: 'user',
        text: [`${tag}${answers}`, note?.text ?? ''].filter(Boolean).join('\n\n'),
        images: results.flatMap((r) => r.images ?? []),
      },
    ];
  }
  const shown = results.map((r, i) => ({
    ...r,
    output: (i === 0 ? tag : '') + r.output + (note && i === results.length - 1 ? `\n\n${note.text}` : ''),
  }));
  return [
    {
      role: 'assistant',
      text,
      images: [],
      // The ids carry over: every result below answers one of these calls, whoever made it.
      toolCalls: calls.map((c) => ({ id: idOf(c.id), name: c.name, input: c.input, ...(own ? { signature: c.signature } : {}) })),
      ...(own ? { thinking: calls[0].thinking, reasoning: unit.reasoning } : {}),
    },
    { role: 'tool', text: '', images: [], results: shown },
  ];
}

/**
 * The request history: every unit, with compressed ranges swapped for their summaries, and with
 * `orchestratorSource` set the steps another model wrote lose what only their own API can read.
 */
export async function buildWire(units: Unit[], blocks: CompressionBlock[], opts: WireOptions): Promise<WireMessage[]> {
  const ranges = applied(units, blocks);
  // Tool ids are handed out by whoever made the call, so they get checked once per request against
  // what this API reads, calls and their results together.
  const idOf = idsFor(
    opts.endpointType,
    units.flatMap((u) => (u.kind === 'step' ? u.calls.map((c) => c.id) : []))
  );
  const out: WireMessage[] = [];
  let r = 0;
  let lastStep = -1;
  for (let j = units.length - 1; j >= 0; j--) {
    if (units[j].kind === 'step') {
      lastStep = j;
      break;
    }
  }
  for (let i = 0; i < units.length; i++) {
    const range = ranges[r];
    if (range && range.start === i) {
      out.push({ role: 'user', text: summaryText(range.block, rangeLabel(units, range.start, range.end)), images: [] });
      i = range.end;
      r++;
      continue;
    }
    const unit = units[i];
    if (unit.kind === 'user') out.push(await userToWire(unit, opts));
    else if (unit.kind === 'step') out.push(...(await stepToWire(unit, { ...opts, latest: i === lastStep }, idOf)));
    else out.push({ role: 'assistant', text: unit.text, images: [] });
  }
  return out;
}

/**
 * What a unit costs as sent: itself, and the context note that follows it. Notes aren't part of
 * the unit, which is shared and cached, so they're counted here.
 */
const costOf = (unit: Unit, notes: Record<string, ContextNote> | undefined) => {
  const note = notes?.[unit.key];
  return unit.tokens + (note ? tokensOf(note.text) : 0);
};

/** Estimated tokens of the history as sent, after compression, with the notes that go with it. */
export function visibleTokens(units: Unit[], blocks: CompressionBlock[], notes?: Record<string, ContextNote>) {
  const ranges = applied(units, blocks);
  let total = units.reduce((n, u) => n + costOf(u, notes), 0);
  for (const { block, start, end } of ranges) {
    for (let i = start; i <= end; i++) total -= costOf(units[i], notes);
    total += tokensOf(block.summary) + 15;
  }
  return total;
}

// ---- compress / decompress ---------------------------------------------------------------------

class ContextError extends Error {}

function parseRef(units: Unit[], value: unknown) {
  const m = String(value ?? '').trim().match(/^m?(\d+)$/i);
  const index = m ? units.findIndex((u) => u.ref === parseInt(m[1], 10)) : -1;
  if (index < 0) throw new ContextError(`Unknown ref "${value}". Refs look like m12; check context_status.`);
  return index;
}

function nextBlockId(blocks: CompressionBlock[]) {
  let max = 0;
  const visit = (list: CompressionBlock[]) =>
    list.forEach((b) => {
      max = Math.max(max, parseInt(b.id.slice(1), 10) || 0);
      if (b.children) visit(b.children);
    });
  visit(blocks);
  return `b${max + 1}`;
}

/**
 * Adds a block over units [start, end], absorbing the blocks inside it as children. Fails on a
 * block that straddles either edge.
 */
function addBlock(
  units: Unit[],
  blocks: CompressionBlock[],
  start: number,
  end: number,
  summary: string,
  flags: Pick<CompressionBlock, 'auto' | 'compacted'> = {}
) {
  const ranges = applied(units, blocks);
  const inside: CompressionBlock[] = [];
  for (const r of ranges) {
    if (r.end < start || r.start > end) continue;
    if (r.start >= start && r.end <= end) inside.push(r.block);
    else if (r.start <= start && r.end >= end) {
      throw new ContextError(`${rangeLabel(units, start, end)} is already compressed in ${r.block.id}.`);
    } else {
      throw new ContextError(
        `The range overlaps ${r.block.id} (${rangeLabel(units, r.start, r.end)}); widen it to cover all of ${r.block.id}, or stop before it.`
      );
    }
  }
  // Blocks whose ends no longer exist (after a regenerate) are dropped here too.
  const live = new Set(ranges.map((r) => r.block));
  const block: CompressionBlock = {
    id: nextBlockId(blocks),
    start: units[start].key,
    end: units[end].key,
    summary: summary.trim(),
    createdAt: Date.now(),
    ...flags,
    ...(inside.length ? { children: inside } : {}),
  };
  const next = [...blocks.filter((b) => live.has(b) && !inside.includes(b)), block];
  const saved = Math.max(0, visibleTokens(units, blocks) - visibleTokens(units, next));
  return { block, blocks: next, saved };
}

export type ContextScope = {
  conversationId: string;
  replyId: string;
  /** Step of the call being run: it, and everything after it, can't be compressed yet. */
  step?: string;
};

function load(scope: ContextScope) {
  const conversation = useChats.getState().conversations[scope.conversationId];
  if (!conversation) throw new ContextError('This chat no longer exists.');
  const units = historyUnits(conversation, scope.replyId);
  const current = units.findIndex((u) => u.message.id === scope.replyId && u.calls.some((c) => c.step === scope.step));
  return { units, blocks: conversation.compressions ?? [], protectedFrom: current < 0 ? units.length : current };
}

/** The compress tool: replaces each range with the model's summary. */
export function compress(scope: ContextScope, ranges: { from?: unknown; to?: unknown; summary?: unknown }[]) {
  if (!Array.isArray(ranges) || !ranges.length) throw new ContextError('Pass at least one range: {from, to, summary}.');
  const state = load(scope);
  let { blocks } = state;
  const report: string[] = [];
  for (const range of ranges) {
    const start = parseRef(state.units, range.from);
    const end = parseRef(state.units, range.to ?? range.from);
    const summary = typeof range.summary === 'string' ? range.summary : '';
    if (start > end) throw new ContextError(`"from" (${range.from}) comes after "to" (${range.to}).`);
    if (end >= state.protectedFrom) {
      throw new ContextError('A range can only cover history before this tool call; the current step is still in use.');
    }
    if (summary.trim().length < 20) throw new ContextError('Each range needs a real summary that can stand in for it.');
    const result = addBlock(state.units, blocks, start, end, summary);
    blocks = result.blocks;
    const absorbed = result.block.children?.length ? `, absorbing ${result.block.children.map((c) => c.id).join(', ')}` : '';
    report.push(`${rangeLabel(state.units, start, end)} → ${result.block.id} (saves ~${formatTokens(result.saved)} tokens${absorbed})`);
  }
  useChats.getState().setCompressions(scope.conversationId, blocks);
  return `Compressed ${report.join('; ')}. Context now ~${formatTokens(visibleTokens(state.units, blocks))} tokens of history.`;
}

/** The decompress tool: restores a block one tier (its children come back), or fully. */
export function decompress(scope: ContextScope, id: unknown, full: boolean) {
  const { units, blocks } = load(scope);
  const target = blocks.find((b) => b.id === id);
  if (!target) {
    const parent = blocks.find((b) => JSON.stringify(b.children ?? []).includes(`"id":"${id}"`));
    throw new ContextError(parent ? `${id} is inside ${parent.id}; decompress ${parent.id} first.` : `No block "${id}".`);
  }
  const next = blocks.flatMap((b) => (b === target ? (full ? [] : (b.children ?? [])) : [b]));
  useChats.getState().setCompressions(scope.conversationId, next);
  const added = visibleTokens(units, next) - visibleTokens(units, blocks);
  const restored = full || !target.children?.length ? 'original messages' : `blocks ${target.children.map((c) => c.id).join(', ')}`;
  return `Restored ${target.id} to its ${restored} (+~${formatTokens(added)} tokens). They appear in place from your next step.`;
}

function unitLabel(u: Unit) {
  if (u.kind === 'user') return `user: "${u.text.replace(/\s+/g, ' ').slice(0, 70)}"`;
  if (u.kind === 'step') return u.calls.map((c) => describeCall(c.name, c.input)).join(', ');
  return 'assistant text';
}

function searchable(u: Unit) {
  const parts = [u.text];
  for (const p of u.message.content) if (u.kind === 'user' && p.type === 'file') parts.push(p.name, p.text ?? '');
  for (const c of u.calls) parts.push(c.name, JSON.stringify(c.input), c.output ?? '');
  return parts.join('\n');
}

/** Whether `text` contains the lowercased query `q`, or every word of it. */
export function textMatches(text: string, q: string) {
  const lower = text.toLowerCase();
  return lower.includes(q) || q.split(/\s+/).every((w) => lower.includes(w));
}

/** A stretch of `text` around the first place the lowercased query `q` (or its first word) occurs. */
export function textSnippet(text: string, q: string) {
  const lower = text.toLowerCase();
  let at = lower.indexOf(q);
  if (at < 0) at = lower.indexOf(q.split(/\s+/)[0]);
  return text.slice(Math.max(0, at - 80), at + 160).replace(/\s+/g, ' ').trim();
}

/** The search_context tool: finds units and summaries mentioning `query`. */
export function searchContext(scope: ContextScope, query: unknown) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) throw new ContextError('Pass a query.');
  const { units, blocks } = load(scope);
  const ranges = applied(units, blocks);
  const blockOf = (i: number) => ranges.find((r) => i >= r.start && i <= r.end)?.block.id;
  const hits: string[] = [];
  const snippet = (text: string) => textSnippet(text, q);
  const matches = (text: string) => textMatches(text, q);
  for (const r of ranges) {
    if (matches(r.block.summary)) hits.push(`${r.block.id} summary (${rangeLabel(units, r.start, r.end)}): …${snippet(r.block.summary)}…`);
  }
  units.forEach((u, i) => {
    const text = searchable(u);
    if (!matches(text)) return;
    const where = u.ref ? refName(u.ref) : `text after ${rangeLabel(units, 0, i) || 'start'}`;
    const block = blockOf(i);
    hits.push(`${where}${block ? ` (in ${block})` : ''} ${unitLabel(u)}: …${snippet(text)}…`);
  });
  if (!hits.length) return `Nothing in this chat matches "${query}".`;
  return hits.slice(0, 30).join('\n') + (hits.length > 30 ? `\n[${hits.length - 30} more matches]` : '');
}

/** The context_status tool: size of the history, blocks, and the largest uncompressed units. */
export function contextStatus(scope: ContextScope, budget: number) {
  const { units, blocks, protectedFrom } = load(scope);
  const ranges = applied(units, blocks);
  const covered = new Set(ranges.flatMap((r) => units.slice(r.start, r.end + 1).map((u) => u.key)));
  const notes = useChats.getState().conversations[scope.conversationId]?.notes;
  const lines = [`History: ~${formatTokens(visibleTokens(units, blocks, notes))} tokens (budget ~${formatTokens(budget)}).`];
  if (ranges.length) {
    lines.push('', 'Compressed blocks:');
    for (const r of ranges) {
      const original = units.slice(r.start, r.end + 1).reduce((n, u) => n + u.tokens, 0);
      lines.push(
        `- ${r.block.id} ${rangeLabel(units, r.start, r.end)}${r.block.auto ? ' (auto)' : r.block.compacted != null ? ' (/compact)' : ''}: ${formatTokens(original)} → ${formatTokens(
          tokensOf(r.block.summary)
        )} tokens. ${r.block.summary.replace(/\s+/g, ' ').slice(0, 90)}…`
      );
    }
  }
  const open = units
    .map((u, i) => ({ u, i }))
    .filter(({ u, i }) => u.ref && !covered.has(u.key) && i < protectedFrom)
    .sort((a, b) => b.u.tokens - a.u.tokens)
    .slice(0, 15);
  if (open.length) {
    lines.push('', 'Largest uncompressed (compressible) units:');
    for (const { u } of open) lines.push(`- ${refName(u.ref!)} ~${formatTokens(u.tokens)} tokens: ${unitLabel(u)}`);
  }
  return lines.join('\n');
}

// ---- automatic compression -------------------------------------------------------------------

function mechanicalSummary(units: Unit[], blocks: CompressionBlock[], start: number, end: number) {
  const ranges = applied(units, blocks);
  const lines: string[] = [];
  for (let i = start; i <= end; i++) {
    const r = ranges.find((x) => x.start === i);
    if (r) {
      lines.push(`- ${r.block.id}: ${r.block.summary.replace(/\s+/g, ' ').slice(0, 400)}`);
      i = r.end;
      continue;
    }
    const u = units[i];
    if (u.kind === 'user') lines.push(`- ${refName(u.ref!)} user: ${u.text.replace(/\s+/g, ' ').slice(0, 300)}`);
    else if (u.kind === 'step') {
      const calls = u.calls.map((c) => `${describeCall(c.name, c.input)} → ${(c.output ?? '').replace(/\s+/g, ' ').slice(0, 120)}`);
      lines.push(`- ${refName(u.ref!)} ${u.text ? `${u.text.replace(/\s+/g, ' ').slice(0, 120)} ` : ''}[${calls.join('; ')}]`);
    } else lines.push(`- assistant: ${u.text.replace(/\s+/g, ' ').slice(0, 200)}`);
  }
  let body = lines.join('\n');
  if (body.length > 6000) body = `${body.slice(0, 2000)}\n…\n${body.slice(-3500)}`;
  return `[Compressed automatically because the chat outgrew the context budget. One line per item; use search_context and decompress for details.]\n${body}`;
}

/** Estimated tokens of a chat's history as it would be sent now. */
export function historyTokens(conversationId: string, replyId: string) {
  const conversation = useChats.getState().conversations[conversationId];
  if (!conversation) return 0;
  return visibleTokens(historyUnits(conversation, replyId), conversation.compressions ?? [], conversation.notes);
}

/**
 * Once the history estimate passes `trigger` tokens, compresses old history into mechanical
 * summaries until it drops to `target`: first everything before the latest user message, then
 * earlier steps of the reply in progress. The latest user message and the latest step stay as
 * they are. Returns whether anything changed.
 */
export function autoCompress(conversationId: string, replyId: string, trigger: number, target: number) {
  const conversation = useChats.getState().conversations[conversationId];
  if (!conversation) return false;
  const units = historyUnits(conversation, replyId);
  const notes = conversation.notes;
  let blocks = conversation.compressions ?? [];
  if (visibleTokens(units, blocks, notes) <= trigger) return false;

  const lastUser = units.map((u) => u.kind).lastIndexOf('user');
  const lastStep = units.map((u) => u.kind).lastIndexOf('step');
  const spans: [number, number][] = [[0, lastUser - 1]];
  if (lastStep > lastUser) spans.push([lastUser + 1, lastStep - 1]);

  let changed = false;
  for (const [lo, hi] of spans) {
    let total = visibleTokens(units, blocks, notes);
    if (total <= target) break;
    const ranges = applied(units, blocks);
    // Start on a tagged unit; a block that reaches into the span from before it can't be split.
    let start = lo;
    while (start <= hi && !units[start].ref) start++;
    if (ranges.some((r) => r.start < start && r.end >= start)) continue;
    let end = -1;
    let lastNew = -1;
    for (let i = start; i <= hi && total > target; i++) {
      const r = ranges.find((x) => x.start <= i && x.end >= i);
      if (r) {
        // An existing block gets absorbed: what it costs now is its summary.
        if (r.end > hi) break;
        total -= tokensOf(r.block.summary) + 15;
        i = r.end;
      } else {
        total -= costOf(units[i], notes);
        if (units[i].ref) lastNew = i;
      }
      end = i;
    }
    // Ranges end on a tagged unit, so step back over closing texts.
    while (end >= start && !units[end].ref) end--;
    // Re-wrapping blocks without any new history in them would only nest deeper.
    if (end < start || lastNew < 0) continue;
    try {
      ({ blocks } = addBlock(units, blocks, start, end, mechanicalSummary(units, blocks, start, end), { auto: true }));
      changed = true;
    } catch {
      // A block straddles the span's end; leave this span alone.
    }
  }
  if (changed) useChats.getState().setCompressions(conversationId, blocks);
  return changed;
}

// ---- /compact ------------------------------------------------------------------------------------

/** What the summary from /compact starts with, for the model; the chat shows the summary without it. */
export const COMPACT_HEADER =
  '[The user compacted the chat with /compact: this summary stands in for the whole conversation before this point.]';

/**
 * The key of the last unit /compact would cover: the newest history unit, as long as the history
 * isn't one compressed block already. Null when there is nothing (new) to compact.
 */
export function compactEnd(conversationId: string) {
  const conversation = useChats.getState().conversations[conversationId];
  if (!conversation) return null;
  const units = historyUnits(conversation);
  if (!units.length) return null;
  const ranges = applied(units, conversation.compressions ?? []);
  if (ranges.length === 1 && ranges[0].start === 0 && ranges[0].end === units.length - 1) return null;
  return units[units.length - 1].key;
}

/**
 * Replaces the history from its start to unit `endKey` with `summary`, absorbing the blocks
 * inside as children (decompress brings them back). Returns the tokens it replaced and the
 * tokens it costs now.
 */
export function compactHistory(conversationId: string, endKey: string, summary: string) {
  const conversation = useChats.getState().conversations[conversationId];
  if (!conversation) throw new ContextError('This chat no longer exists.');
  const units = historyUnits(conversation);
  const end = units.findIndex((u) => u.key === endKey);
  if (end < 0) throw new ContextError('The chat changed while it was being compacted. Try again.');
  const blocks = conversation.compressions ?? [];
  const before = visibleTokens(units.slice(0, end + 1), blocks);
  const result = addBlock(units, blocks, 0, end, `${COMPACT_HEADER}\n\n${summary.trim()}`, { compacted: before });
  useChats.getState().setCompressions(conversationId, result.blocks);
  return { before, after: tokensOf(result.block.summary) };
}

/**
 * The /compact block ending on message `messageId`, searched for among absorbed blocks too, so the
 * chat can mark where each compaction happened.
 */
export function compactionAt(blocks: CompressionBlock[] | undefined, messageId: string): CompressionBlock | undefined {
  for (const b of blocks ?? []) {
    if (b.compacted != null && (b.end === messageId || b.end.startsWith(`${messageId}:`))) return b;
    const inner = compactionAt(b.children, messageId);
    if (inner) return inner;
  }
  return undefined;
}

export { ContextError };
