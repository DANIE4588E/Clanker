import type { Message } from '@/store/chats';
import type { AgentRun, AttachmentPart, ContentPart, ToolPart } from './providers';

/**
 * What the chat list keeps of each chat without its messages (see store/chats and lib/storage):
 * enough for lists, the usage heatmap and the Library, so a chat's messages are only read from
 * disk once something needs them. Pure functions only: the store imports this module.
 */

// ---- settling --------------------------------------------------------------------------------

/** A tool call the model is still writing. */
export function isDraft(part: ContentPart): boolean {
  return part.type === 'tool' && part.status === 'writing';
}

/**
 * Settles a reply that stopped partway, so the history stays valid for the API: tool calls that
 * never got a result are marked failed, and calls the model never finished writing are dropped.
 */
export function interruptContent(content: ContentPart[]): ContentPart[] {
  return content
    .filter((p) => !isDraft(p))
    .map((p) => {
      if (p.type !== 'tool') return p;
      // A subagent the reply started stops with it, and so do the ones it started.
      const agent =
        p.agent && (p.agent.status === 'running' || p.agent.status === 'queued')
          ? { ...p.agent, status: 'stopped' as const, content: interruptContent(p.agent.content), finishedAt: p.agent.finishedAt ?? Date.now() }
          : p.agent;
      return p.status === 'running'
        ? { ...p, status: 'error' as const, output: p.output ?? 'Interrupted before it finished.', ...(agent ? { agent } : {}) }
        : agent !== p.agent
          ? { ...p, agent }
          : p;
    });
}

// ---- files a reply handed over (the Library and the turn's file chips) -----------------------

/** Files a reply handed over with present_files, or null when it handed over none. */
export function presentedIn(content: ContentPart[]): string[] | null {
  const calls = content.filter((p) => p.type === 'tool' && p.name === 'present_files' && p.status === 'done');
  if (!calls.length) return null;
  return [...new Set(calls.flatMap((p) => (p.type === 'tool' ? (p.files ?? []) : [])))];
}

/** Every workspace file a reply's tool calls created or changed, in the order first touched. */
export function touchedIn(content: ContentPart[]): string[] {
  return [...new Set(content.flatMap((p) => (p.type === 'tool' ? (p.files ?? []) : [])))];
}

// For replies that didn't say which files were for the user: what agents make for themselves.
const SCRATCH_DIR = /(^|\/)(\.[^/]*|__pycache__|node_modules|tmp|temp|scratch|cache|venv|\.venv)\//i;
const SCRATCH_NAME =
  /^(test|tests|check|verify|validate|debug|scratch|tmp|temp|probe|inspect|try|sanity|lint)([-_. \d]|$)|[-_.](test|spec|check|debug|tmp)\.[^./]+$|\.(pyc|log|map|tmp|bak|lock|orig)$/i;

/** Whether a path looks like a helper an agent wrote for its own use: a check, a test, a temp file. */
export const looksScratch = (path: string) => SCRATCH_DIR.test(path) || SCRATCH_NAME.test(path.split('/').pop() ?? path);

// A reply can touch thousands of files (a build, an install). The chat list keeps each reply's files
// and is rewritten as chats change, so what is listed is bounded.
const MAX_REPLY_FILES = 100;

/** The files a reply made for the user (see presentedIn), for the Library. */
export const deliverablesOf = (content: ContentPart[]) =>
  (presentedIn(content) ?? touchedIn(content).filter((p) => !looksScratch(p))).slice(0, MAX_REPLY_FILES);

/** Whether a stored summary lists more files for one reply than the bound allows, so predates it. */
export function oversizedSummary(summary: unknown): boolean {
  const perReply = new Map<number, number>();
  for (const [, at] of (summary as ChatSummary | undefined)?.f ?? []) perReply.set(at, (perReply.get(at) ?? 0) + 1);
  return [...perReply.values()].some((n) => n > MAX_REPLY_FILES);
}

// ---- per-chat facts --------------------------------------------------------------------------

// lib/context's estimate; imported from there it would make a cycle through the store.
const CHARS_PER_TOKEN = 4;

const textOf = (m: Pick<Message, 'content'>) => m.content.map((p) => (p.type === 'text' ? p.text : '')).join('');

/**
 * Usage is summed over spans this long. Every time zone is a whole number of quarter hours off
 * UTC, so a span never straddles a local midnight: days worked out from spans match the replies'.
 */
export const USAGE_SPAN = 15 * 60 * 1000;

/**
 * The usage of the replies in one span with one model: [span start, model (null: the chat's
 * own), input, output, cached, cacheable, requests]. A reply the orchestrator ran on two models
 * appears in one line per model (see lib/chatIndex's ownUsage). See lib/activity.
 */
export type UsageBucket = [number, string | null, number, number, number, number, number];

/** A file or image the user attached, for the Library. */
export type UploadRef = {
  /** "<message id>:<part index>". */
  k: string;
  /** The message's id. */
  m: string;
  at: number;
  /** In the chat list, the part without its inlined text (which stays in the chat's own file). */
  part: AttachmentPart;
  /** Set in the chat list when the part has inlined text. */
  t?: 1;
  /** The file's size, or its inlined text's length. */
  z?: number;
};

/** A workspace file a reply handed over: [path, when the reply was written]. */
export type FileRef = [string, number];

export type ChatSummary = {
  /** How many messages the chat has. */
  n: number;
  /** Its last message was still being written. */
  w?: 1;
  /** That message is a reply the app may pick up again (see resumeInterruptedReplies in lib/chat). */
  r?: 1;
  /** That reply is waiting on the user (see waitingOn). */
  q?: Waiting;
  /** The first line of the last message the user sent. */
  p?: string;
  u?: UsageBucket[];
  up?: UploadRef[];
  /** Files replies handed over, as they'd be once the chat is loaded (a cut-off reply settled). */
  f?: FileRef[];
};

type UsageTuple = [number, string | null, number, number, number, number, number];

type Facts = {
  /** The reply's own usage, then that of the subagents it started, by model. */
  usage: UsageTuple[];
  uploads: UploadRef[];
  /** For the chat list: what the reply handed over, a reply still being written as if settled. */
  files: string[];
};

const facts = new WeakMap<Message, Facts>();

/** One message's share of the summary, kept per message: a streamed token only redoes the last one. */
function factsOf(m: Message): Facts {
  let f = facts.get(m);
  if (f) return f;
  const usage: UsageTuple[] = [];
  if (m.role === 'assistant') {
    usage.push(...ownUsage(m));
    for (const run of agentRuns(m.content)) {
      const u = sumSteps(run.steps ?? [], run.startedAt, run.model);
      if (u[2] || u[3]) usage.push(u);
    }
  }
  const uploads: UploadRef[] = [];
  if (m.role === 'user') {
    m.content.forEach((p, i) => {
      if ((p.type !== 'image' && p.type !== 'file') || (p.type === 'file' && p.uploading)) return;
      uploads.push({ k: `${m.id}:${i}`, m: m.id, at: m.createdAt, part: p });
    });
  }
  const files =
    m.role === 'assistant' ? deliverablesOf(m.status === 'streaming' ? interruptContent(m.content) : m.content) : [];
  f = { usage, uploads, files };
  facts.set(m, f);
  return f;
}

const usageKey = (u: UsageTuple) => `${u[0]}\n${u[1] ?? '\u0000'}`;

/** The upload as the chat list keeps it: its inlined text out, its size in. */
function stripUpload(u: UploadRef): UploadRef {
  const { text, ...part } = u.part as AttachmentPart & { text?: string };
  const size = part.type === 'file' ? (part.size ?? text?.length) : undefined;
  return { ...u, part: part as AttachmentPart, ...(text != null ? { t: 1 as const } : {}), ...(size != null ? { z: size } : {}) };
}

// ---- folding a message list, re-used while a reply streams ---------------------------------------
//
// The chat list, the Usage page and the Library fold facts out of every message of every chat.
// While a reply streams that folding is asked again on every save, of a list whose only change is
// its last message: the store replaces the list, never a message in it. So the fold runs one
// message at a time into a cached aggregate (`settled`, over the list but its last message), and a
// new list that shares an aggregate's messages by identity starts from it instead of from scratch.
// Lists that don't (a truncate, a fork switch, a patched older message) simply fold again.

type Agg = {
  /** The fold covers `arr`'s first `cut` messages, `arr` being the list it was last asked for. */
  cut: number;
  /** Usage summed by span and model, in order of first reply. Owned by this fold, never handed out. */
  usage: Map<string, UsageBucket>;
  /** Uploads in reply order: whole parts for the Library, listed form for the chat list. */
  rawUploads: UploadRef[];
  uploads: UploadRef[];
  files: FileRef[];
  /** The index of the last user message folded (-1: none). */
  lastUser: number;
};

// A fold must not keep an unloaded or deleted conversation alive.
const recent = new WeakMap<Message, { arr: Message[]; agg: Agg }>();

const emptyAgg = (): Agg => ({ cut: 0, usage: new Map(), rawUploads: [], uploads: [], files: [], lastUser: -1 });

function fold(agg: Agg, m: Message, i: number) {
  const f = factsOf(m);
  for (const u of f.usage) {
    const key = usageKey(u);
    const b = agg.usage.get(key);
    if (!b) agg.usage.set(key, [...u]);
    else for (let j = 2; j < 7; j++) (b[j] as number) += u[j] as number;
  }
  for (const u of f.uploads) {
    agg.rawUploads.push(u);
    agg.uploads.push(stripUpload(u));
  }
  for (const path of f.files) agg.files.push([path, m.createdAt]);
  if (m.role === 'user') agg.lastUser = i;
}

/** The fold of every message of `arr` but the last, which may still be streaming. */
function settled(arr: Message[]): Agg {
  const want = Math.max(arr.length - 1, 0);
  if (!want) return emptyAgg();
  const e = recent.get(arr[0]) ?? { arr, agg: emptyAgg() };
  recent.set(arr[0], e);
  // Re-use the fold only as far as its messages are the same objects in the same places.
  let ok = 0;
  while (ok < e.agg.cut && ok < want && e.arr[ok] === arr[ok]) ok++;
  if (ok < e.agg.cut) e.agg = emptyAgg();
  for (let i = e.agg.cut; i < want; i++) fold(e.agg, arr[i], i);
  e.agg.cut = want;
  e.arr = arr;
  return e.agg;
}

/** The fold's usage buckets, with the last message's usage added on (the fold's own are left alone). */
function withLast(agg: Agg, last: Message | undefined): UsageBucket[] {
  const merged = new Map<string, UsageBucket>();
  for (const [key, b] of agg.usage) merged.set(key, [...b]);
  if (last)
    for (const u of factsOf(last).usage) {
      const key = usageKey(u);
      const b = merged.get(key);
      if (!b) merged.set(key, [...u]);
      else for (let j = 2; j < 7; j++) (b[j] as number) += u[j] as number;
    }
  return [...merged.values()];
}

function sumSteps(steps: NonNullable<Message['steps']>, at: number, model: string | null): UsageTuple {
  let input = 0;
  let output = 0;
  let cached = 0;
  let cacheable = 0;
  for (const s of steps) {
    output += s.tokens;
    input += s.input ?? 0;
    if (s.input && s.cached != null) {
      cached += s.cached;
      cacheable += s.input;
    }
  }
  return [at - (at % USAGE_SPAN), model, input, output, cached, cacheable, Math.max(steps.length, 1)];
}

/** The model a response ran on: the one recorded with it (see lib/stats), else the reply's own. */
const stepModel = (step: NonNullable<Message['steps']>[number], replyModel: string | null) =>
  (step as { model?: string }).model ?? replyModel;

/**
 * A reply's own usage, one line per model that worked on it, in the order they first came. A reply
 * the orchestrator runs on two models counts each response once, under the model that served it, so
 * its parts add up to exactly what the reply used. Replies from before that was recorded have one
 * line, under the chat's model, as they always did.
 */
function ownUsage(m: Message): UsageTuple[] {
  const steps = m.steps ?? [];
  if (!steps.length) {
    // A reply with no per-response numbers (a remote one): its output estimated from its text.
    const own = sumSteps(steps, m.createdAt, m.model ?? null);
    own[3] = Math.ceil(textOf(m).length / CHARS_PER_TOKEN);
    return own[2] || own[3] ? [own] : [];
  }
  const order: (string | null)[] = [];
  const byModel = new Map<string | null, typeof steps>();
  for (const s of steps) {
    const key = stepModel(s, m.model ?? null);
    const list = byModel.get(key);
    if (list) list.push(s);
    else {
      byModel.set(key, [s]);
      order.push(key);
    }
  }
  const out: UsageTuple[] = [];
  for (const key of order) {
    const own = sumSteps(byModel.get(key)!, m.createdAt, key);
    if (own[2] || own[3]) out.push(own);
  }
  return out;
}

/** The runs of every subagent in a reply, nested ones included (see lib/subagents). */
function agentRuns(content: ContentPart[]): AgentRun[] {
  return content.flatMap((p) => (p.type === 'tool' && p.agent ? [p.agent, ...agentRuns(p.agent.content)] : []));
}

const buckets = new WeakMap<Message[], UsageBucket[]>();

/** The chat's usage by span and model (see UsageBucket), in order of first reply. */
export function usageBuckets(messages: Message[]): UsageBucket[] {
  let out = buckets.get(messages);
  if (out) return out;
  out = withLast(settled(messages), messages[messages.length - 1]);
  buckets.set(messages, out);
  return out;
}

export type LibraryRefs = { uploads: UploadRef[]; files: FileRef[] };

const liveRefs = new WeakMap<Message[], LibraryRefs>();

/**
 * What the chat adds to the Library: its uploads, newest first, and the files its finished replies
 * handed over, in order. With the full parts, as the loaded chat has them.
 */
export function libraryRefs(messages: Message[]): LibraryRefs {
  let out = liveRefs.get(messages);
  if (out) return out;
  const agg = settled(messages);
  const uploads = [...agg.rawUploads];
  const files = [...agg.files];
  const last = messages[messages.length - 1];
  if (last) {
    const f = factsOf(last);
    uploads.push(...f.uploads);
    if (last.status !== 'streaming') for (const path of f.files) files.push([path, last.createdAt]);
  }
  out = { uploads: uploads.reverse(), files };
  liveRefs.set(messages, out);
  return out;
}

/** What a reply waits on the user for: questions to answer (ask_user), a plan to approve (exit_plan_mode), or a command to allow (Accept edits mode). */
export type Waiting = 'ask' | 'plan' | 'confirm';

/** A call waiting for permission; `from` names the subagent making it. */
export type PendingApproval = { part: ToolPart; from?: string };

const findApprovals = (content: ContentPart[], from?: string): PendingApproval[] =>
  content.flatMap((p): PendingApproval[] => {
    if (p.type !== 'tool') return [];
    const own = p.status === 'running' && p.approval ? [{ part: p, from }] : [];
    const agent = p.agent;
    return agent && (agent.status === 'running' || agent.status === 'queued') ? [...own, ...findApprovals(agent.content, agent.description)] : own;
  });

// Parts are replaced rather than changed, and this is asked about every reply as one streams.
const approvalCache = new WeakMap<ContentPart[], PendingApproval[]>();

/** The calls waiting for permission in a reply's content, its subagents' included. */
export function approvalsIn(content: ContentPart[]): PendingApproval[] {
  let found = approvalCache.get(content);
  if (!found) approvalCache.set(content, (found = findApprovals(content)));
  return found;
}

/**
 * Every call of a chat waiting for permission. Background subagents stay on the reply that started
 * them after it's finished and another has taken over, so all the replies are looked through; with
 * nothing being written, none of them is still working.
 */
export function pendingApprovals(messages: Message[]): PendingApproval[] {
  if (messages[messages.length - 1]?.status !== 'streaming') return [];
  return messages.flatMap((m) => approvalsIn(m.content));
}

/** A call the reply waits on the user to answer, and what it waits for; `from` names the subagent making it. */
export type WaitingCall = { kind: Waiting; part: ToolPart; from?: string };

/**
 * The calls the reply being written waits on: its questions and plans, then every call waiting for
 * permission, its subagents' included. Only the last message can wait on a question or a plan, and
 * only while it's still being written: what it asks shows where the user can answer it.
 */
export function waitingCalls(messages: Message[]): WaitingCall[] {
  const last = messages[messages.length - 1];
  if (last?.status !== 'streaming') return [];
  const waiting: WaitingCall[] = [];
  for (const p of last.content) {
    if (p.type !== 'tool' || p.status !== 'running') continue;
    if (p.name === 'ask_user') waiting.push({ kind: 'ask', part: p });
    else if (p.name === 'exit_plan_mode') waiting.push({ kind: 'plan', part: p });
  }
  for (const { part, from } of pendingApprovals(messages)) waiting.push({ kind: 'confirm', part, from });
  return waiting;
}

/** What the reply being written is waiting on the user for, if anything. The one to name in a list. */
export function waitingOn(messages: Message[]): Waiting | undefined {
  const kinds = new Set(waitingCalls(messages).map((w) => w.kind));
  return kinds.has('ask') ? 'ask' : kinds.has('plan') ? 'plan' : kinds.has('confirm') ? 'confirm' : undefined;
}

/** The first line of a message's text, cached: lists ask for it again on every save. */
const previewLines = new WeakMap<Message, string>();

function firstLine(m: Message): string {
  let line = previewLines.get(m);
  if (line === undefined) {
    line = textOf(m).trim().split('\n')[0];
    previewLines.set(m, line);
  }
  return line;
}

/** The first line of the last message the user sent. */
export function previewOf(messages: Message[]): string {
  const lastUser = messages.findLast((m) => m.role === 'user');
  return lastUser ? firstLine(lastUser) : '';
}

// Lists show the preview on one line; nothing past this is ever seen.
const PREVIEW_CHARS = 300;

const summaries = new WeakMap<Message[], ChatSummary>();

/** The chat list's summary of a chat's messages (see ChatSummary). */
export function summarize(messages: Message[]): ChatSummary {
  let s = summaries.get(messages);
  if (s) return s;
  const last = messages[messages.length - 1];
  const working = last?.status === 'streaming';
  const agg = settled(messages);
  const uploads = [...agg.uploads];
  const files = [...agg.files];
  if (last) {
    const f = factsOf(last);
    for (const u of f.uploads) uploads.push(stripUpload(u));
    for (const path of f.files) files.push([path, last.createdAt]);
  }
  const at = last?.role === 'user' ? messages.length - 1 : agg.lastUser;
  const preview = at < 0 ? '' : firstLine(messages[at]).slice(0, PREVIEW_CHARS);
  const usage = usageBuckets(messages);
  const waiting = waitingOn(messages);
  s = {
    n: messages.length,
    ...(working ? { w: 1 as const } : {}),
    ...(waiting ? { q: waiting } : {}),
    ...(working && last.role === 'assistant' && !last.autoResumed ? { r: 1 as const } : {}),
    ...(preview ? { p: preview } : {}),
    ...(usage.length ? { u: usage } : {}),
    ...(uploads.length ? { up: uploads.reverse() } : {}),
    ...(files.length ? { f: files } : {}),
  };
  summaries.set(messages, s);
  return s;
}
