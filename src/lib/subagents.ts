import { messageText, useChats, withDrafts, withReasoning, withText, type Message } from '@/store/chats';
import { engineSync } from '@/platform/link';
import { whereItRuns } from './devices/runs';
import { resolveBudget, resolveEffort, useSettings } from '@/store/settings';
import { useSubscriptionUsage } from '@/store/subscriptionUsage';
import { localToolsOn } from '@/store/localModels';
import { untilAborted } from './abort';
import { readAttachmentBase64 } from './attachments';
import { ANSWER_NOW, draftInput, isOverflow, withRequest } from './chat';
import { interruptContent, isDraft } from './chatIndex';
import { buildWire, CHARS_PER_TOKEN, tokensOf, unitsOf } from './context';
import { CALL_CUT_OFF, compressionLimits, cutOff, estimateFor, forgetMeasure, OUTPUT_CUT_OFF, recordMeasure } from './contextSize';
import { CLOSE_THINKING, continueThinking, THINKING_RETRIES, ThinkingWatch } from './cutThinking';
import {
  getAdapter,
  isSubscriptionType,
  type AgentRun,
  type ContentPart,
  type Endpoint,
  type StreamResult,
  type ToolCallDraft,
  type ToolPart,
} from './providers';
import { modelMediaInputs, optionsForModel } from './providers/modelOptions';
import { firstLine } from './quotes';
import { stepStats } from './stats';
import { apiKeys, uid } from './storage';
import { availableTools, executeTool, type ToolContext, type ToolOutcome } from './tools';
import { agentChoices, defaultAgentModel, setAgentRunner, SPAWN_AGENT } from './tools/agents';
import { forgetAgent, observerFor } from './tools/observe';
import { subagentSystemPrompt } from './tools/prompt';
import { clip } from './tools/text';

/**
 * Subagents: spawn_agent hands a task to another agent with a fresh context (only the brief), its
 * own tool loop and model, in the chat's workspace, up to the parallelism setting across the whole
 * app; subagents may start their own down to the maximum depth.
 *
 * The chat's own model starts them in the background: the call returns at once, the model may go on
 * working (or message them, see messageAgent), and their reports reach the chat as a message from
 * the app between steps, or, once the model has ended its turn, as soon as one comes in (see
 * lib/chat): it reviews each report while the others work on. Nested agents do the same with their immediate parent.
 *
 * What a subagent does shows on its spawn_agent call (ToolPart.agent), so it is saved and synced
 * with the chat; the nearest agent above keeps its subagents' runs on its own calls, and only the
 * chat's reply is written to the store. The desktop app's page runs all this for the web version too.
 */

// ---- Slots -----------------------------------------------------------------------------------

/**
 * How many subagents may work at once, across the app, is read as it changes. An agent waiting on
 * its own subagents gives its slot up meanwhile, so nesting can't use up every slot and stall.
 * Models running on the phone itself go one at a time on top of that.
 */
class Slots {
  private busy = 0;
  private queue: { resolve: () => void; reject: (e: Error) => void }[] = [];
  constructor(private limit: () => number) {}

  acquire(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new Error('Stopped'));
    if (this.busy < this.limit() && !this.queue.length) {
      this.busy++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const entry = {
        resolve: () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
        reject,
      };
      const onAbort = () => {
        this.queue = this.queue.filter((e) => e !== entry);
        reject(new Error('Stopped'));
      };
      signal.addEventListener('abort', onAbort);
      this.queue.push(entry);
    });
  }

  release() {
    this.busy = Math.max(0, this.busy - 1);
    this.pump();
  }

  /** Lets queued agents in while there's room (also after the limit was raised). */
  pump() {
    while (this.busy < this.limit() && this.queue.length) {
      this.busy++;
      this.queue.shift()!.resolve();
    }
  }
}

const slots = new Slots(() => Math.max(1, useSettings.getState().subagentParallelism));
const onDevice = new Slots(() => 1);
useSettings.subscribe((s, before) => {
  if (s.subagentParallelism !== before.subagentParallelism) slots.pump();
});

/** A running agent's hold on its slots, given up while it waits on its own subagents. */
export class Hold {
  private held = false;
  constructor(
    private local: boolean,
    private signal: AbortSignal
  ) {}
  async take() {
    if (this.held) return;
    await slots.acquire(this.signal);
    if (this.local) {
      try {
        await onDevice.acquire(this.signal);
      } catch (e) {
        slots.release();
        throw e;
      }
    }
    this.held = true;
  }
  give() {
    if (!this.held) return;
    this.held = false;
    if (this.local) onDevice.release();
    slots.release();
  }
}

// ---- Running agents ----------------------------------------------------------------------------

type Runtime = {
  /** Who it is for read-before-write (see tools/observe) and for its own subagents' calls. */
  id: string;
  /** The reply's id and the spawn_agent call ids down to this agent's, joined by "/" (see agentKey). */
  key: string;
  conversationId: string;
  /** The chat's reply the whole tree of agents works for. */
  messageId: string;
  callId: string;
  parent?: Runtime;
  run: Omit<AgentRun, 'content'>;
  /** Its work in full, as its model sees it; what's kept is clipped (see kept). */
  content: ContentPart[];
  /** Its subagents' runs as they last reported, by the id of the call that started each. */
  children: Map<string, AgentRun>;
  controller: AbortController;
  stepController: AbortController;
  wrapUp: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  handle: string;
  active: Map<string, Runtime>;
  inbox: { text: string; fromChild?: string }[];
  waiting: boolean;
  reminded?: boolean;
  wake?: () => void;
  files: Set<string>;
  /** Stopped because the chat's reply ended: nobody is left to read its report. */
  orphaned: boolean;
  /** A workflow step's agent: the runner awaits its report, so it never goes to a chat or an agent above. */
  isolated?: boolean;
  /** A workflow step's agent that may ask the user: the workflow's name. */
  asks?: string;
  /** Where a workflow step's agent shows its work, having no call in a reply to show it on. */
  onRun?: (key: string, run: AgentRun) => void;
};

const running = new Map<string, Runtime>();
const byId = new Map<string, Runtime>();

// ---- A chat's background subagents ----------------------------------------------------------------

/** A background subagent's report, waiting to reach the chat. */
export type AgentReport = { handle: string; description: string; status: AgentRun['status']; output: string; kind?: 'question' | 'progress' };

type Box = { working: Map<string, Runtime>; reports: AgentReport[]; listeners: Set<() => void> };
const boxes = new Map<string, Box>();

function boxOf(conversationId: string): Box {
  let box = boxes.get(conversationId);
  if (!box) boxes.set(conversationId, (box = { working: new Map(), reports: [], listeners: new Set() }));
  return box;
}

const changed = (box: Box) => box.listeners.forEach((l) => l());

/** Whether the chat has subagents working in the background, or reports not yet delivered. */
export function hasAgentWork(conversationId: string) {
  const box = boxes.get(conversationId);
  return !!box && (box.working.size > 0 || box.reports.length > 0);
}

/** Whether reports from the chat's background subagents are waiting to reach it. */
export const hasReports = (conversationId: string) => (boxes.get(conversationId)?.reports.length ?? 0) > 0;

/** How many of the chat's background subagents are still working. */
export const workingAgents = (conversationId: string) => boxes.get(conversationId)?.working.size ?? 0;

/** The reports that came in since the last call, for the chat to deliver. */
export function takeReports(conversationId: string): AgentReport[] {
  const box = boxes.get(conversationId);
  if (!box?.reports.length) return [];
  const reports = box.reports;
  box.reports = [];
  return reports;
}

/** Calls `listener` whenever a background subagent of the chat finishes; returns how to stop listening. */
export function onAgentsChange(conversationId: string, listener: () => void) {
  const box = boxOf(conversationId);
  box.listeners.add(listener);
  return () => box.listeners.delete(listener);
}

/** Stops the chat's background subagents as its reply ends; their reports have nowhere to go. */
export function stopChatAgents(conversationId: string) {
  const box = boxes.get(conversationId);
  if (!box) return;
  for (const rt of box.working.values()) {
    rt.orphaned = true;
    rt.controller.abort();
  }
  box.reports = [];
}

/** The message that brings reports to the chat's model; `still` is how many are still working. */
export function reportsMessage(reports: AgentReport[], still: number) {
  const STATUS: Record<AgentRun['status'], string> = { queued: 'not started', running: 'working', done: 'finished', error: 'failed', stopped: 'stopped' };
  const kind = reports.some((r) => r.kind) ? 'message' : 'report';
  return [
    `[Subagent ${kind}${reports.length === 1 ? '' : 's'}. The app sends this, not the user.]`,
    ...reports.map((r) => `## ${r.handle}: ${r.description} (${r.kind === 'question' ? 'waiting for your reply via message_agent' : r.kind ?? STATUS[r.status]})\n\n${r.output}`),
    still
      ? `${still} subagent${still === 1 ? ' is' : 's are'} still working. Answer waiting agents before ending your turn. Progress needs no reply.`
      : 'All your subagents have finished.',
  ].join('\n\n');
}

function listWorking(conversationId: string): string[] {
  const box = boxes.get(conversationId);
  if (!box) return [];
  return [...box.working.values()].map((rt) => {
    const secs = Math.round((Date.now() - rt.run.startedAt) / 1000);
    const state = rt.waiting ? 'waiting for your reply via message_agent' : rt.run.status === 'queued' ? 'waiting for a slot' : `working for ${secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`}`;
    return `${rt.handle} "${rt.run.description}" (${rt.run.model}): ${state}, ${callsSoFar(rt)} tool calls so far`;
  });
}

/** Whether this agent works for a workflow step rather than the chat's reply. */
const underWorkflow = (rt: Runtime): boolean => (rt.parent ? underWorkflow(rt.parent) : !!rt.isolated);

const callsSoFar = (rt: Runtime) => rt.content.filter((p) => p.type === 'tool').length;

/** Route exactly one edge up the tree. Only top-level events enter the chat. */
function notifyParent(rt: Runtime, output: string, kind?: AgentReport['kind']) {
  const { parent, handle, run } = rt;
  // A workflow step's agent is awaited by the runner, so its report goes there and nowhere else:
  // nothing of it is left in the chat's report box for its model to wake on.
  if (rt.orphaned || rt.isolated) return;
  if (parent) {
    if (parent.controller.signal.aborted || parent.wrapUp) return;
    const label = kind === 'question' ? 'waiting for your reply via message_agent' : kind ?? `report: ${run.status}`;
    parent.inbox.push({ fromChild: handle, text: `${run.description} (${label})\n${output}` });
    parent.wake?.();
  } else {
    const box = boxOf(rt.conversationId);
    box.reports.push({ handle, description: run.description, status: run.status, output, kind });
    changed(box);
  }
}

// Never put both ends of a question to sleep. Remind once, then release the
// child with an explicit non-answer rather than inventing permission or looping.
function remindParent(children: Iterable<Runtime>) {
  for (const child of children) {
    if (!child.waiting || child.controller.signal.aborted || child.wrapUp) continue;
    if (!child.reminded) {
      child.reminded = true;
      notifyParent(child, 'Still waiting. Reply with message_agent before ending your turn, or escalate the decision.', 'question');
    } else {
      child.waiting = false;
      child.inbox.push({ text: 'No decision received. Do not assume approval. Report the blocker and any safe work completed.' });
      child.wake?.();
    }
  }
}

export function remindWaitingAgents(conversationId: string) {
  const box = boxes.get(conversationId);
  if (box && !box.reports.length) remindParent(box.working.values());
}

/** Give up both slots while idle. A child's update cannot answer our own parent question. */
async function waitForMail(rt: Runtime, hold: Hold, signal: AbortSignal) {
  hold.give();
  try {
    await new Promise<void>((resolve) => {
      const check = () => {
        if (!signal.aborted && (rt.waiting || (!rt.inbox.length && rt.active.size))) return;
        signal.removeEventListener('abort', check);
        rt.wake = undefined;
        resolve();
      };
      rt.wake = check;
      signal.addEventListener('abort', check);
      check();
    });
  } finally {
    await hold.take();
  }
}

async function messageAgent(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const handle = typeof input.agent === 'string' ? input.agent.trim() : '';
  const text = typeof input.message === 'string' ? input.message.trim() : '';
  if (!handle || !text) return { output: 'Pass agent (the id spawn_agent returned) and message.', isError: true };
  const sender = ctx.agent && byId.get(ctx.agent.id);
  if (ctx.agent && (!sender || sender.conversationId !== ctx.conversationId || sender.controller.signal.aborted || sender.wrapUp)) {
    return { output: 'This agent is no longer working.', isError: true };
  }
  if (handle === 'parent' && sender) {
    // A workflow step's agent has nobody above it: answer it in the same step instead of putting it
    // to sleep on a reply that would never come and stop the run.
    if (sender.isolated) {
      const answer = sender.asks === undefined ? NO_AGENT_ABOVE : ASK_THE_USER;
      sender.inbox.push({ text: answer });
      sender.wake?.();
      return { output: answer };
    }
    if (sender.waiting) return { output: 'Already waiting for a reply.', isError: true };
    sender.reminded = false;
    sender.waiting = input.wait === true;
    notifyParent(sender, clip(text), sender.waiting ? 'question' : 'progress');
    return { output: sender.waiting ? 'Question sent. You resume when your parent replies.' : 'Update sent. Continue working.' };
  }
  if (input.wait === true) return { output: 'Only questions to your parent can wait.', isError: true };
  const working = sender ? sender.active : boxes.get(ctx.conversationId)?.working;
  const rt = working?.get(handle);
  if (!rt) {
    const ids = working ? [...working.keys()] : [];
    return {
      output: `No subagent "${handle}" is working. ${ids.length ? `Working now: ${ids.join(', ')}.` : 'None are working now; any that finished have reported or will report shortly.'}`,
      isError: true,
    };
  }
  if (rt.wrapUp || rt.controller.signal.aborted) return { output: `${handle} is already writing its report; the message would arrive too late.`, isError: true };
  rt.inbox.push({ text: clip(text) });
  rt.waiting = false;
  rt.wake?.();
  return { output: `Sent to ${handle}. It reads it before its next step.` };
}

/** How a subagent is found from the UI: the reply's id and the spawn_agent call ids down to it. */
export const agentKey = (messageId: string, callIds: string[]) => [messageId, ...callIds].join('/');

const PUBLISH_MS = 200;
const KEPT_OUTPUT = 4000;
const KEPT_THOUGHT = 8000;

/** The start of a long text, as a string of its own: a slice keeps the whole of what it was cut from in memory. */
const head = (text: string, length: number): string => JSON.parse(JSON.stringify(text.slice(0, length)));

/** What `kept` made of a part, and the nested run it had then. */
const keptParts = new WeakMap<ContentPart, { agent?: AgentRun; part: ContentPart }>();

/**
 * Its work as kept with the chat: long outputs clipped, provider-only fields left out. A part that
 * hasn't changed gives the same object each time, so a long run publishing five times a second
 * doesn't copy all of its work, or have everything showing it draw again.
 */
function kept(rt: Runtime): ContentPart[] {
  return rt.content.map((p): ContentPart => {
    if (p.type === 'thought' ? p.text.length <= KEPT_THOUGHT : p.type !== 'tool') return p;
    const agent = p.type === 'tool' ? rt.children.get(p.id) ?? p.agent : undefined;
    const before = keptParts.get(p);
    if (before && before.agent === agent) return before.part;
    let part: ContentPart = p;
    if (p.type === 'thought') part = { ...p, text: head(p.text, KEPT_THOUGHT) + '…' };
    else if (p.type === 'tool') {
      const { thinking: _, signature: __, reasoningField: ___, ...rest } = p;
      part = {
        ...rest,
        ...(p.output && p.output.length > KEPT_OUTPUT ? { output: head(p.output, KEPT_OUTPUT) + '\n…' } : {}),
        ...(agent ? { agent } : {}),
      };
    }
    keptParts.set(p, { agent, part });
    return part;
  });
}

/** Shows where it's at: on the reply for an agent the chat's model started, else on the agent above's call. */
function publish(rt: Runtime, now = false) {
  if (!now) {
    rt.timer ??= setTimeout(() => publish(rt, true), PUBLISH_MS);
    return;
  }
  if (rt.timer) clearTimeout(rt.timer);
  rt.timer = null;
  const run: AgentRun = { ...rt.run, content: kept(rt) };
  if (rt.parent) {
    rt.parent.children.set(rt.callId, run);
    publish(rt.parent, rt.run.status !== 'running');
    return;
  }
  if (rt.isolated) return rt.onRun?.(rt.key, run);
  useChats.getState().patchTool(rt.conversationId, rt.messageId, rt.callId, { agent: run });
}

/** The chat's agent with that key; another chat's never answers to it. */
const agentIn = (conversationId: string, key: string) => {
  const rt = running.get(key);
  return rt?.conversationId === conversationId ? rt : undefined;
};

/**
 * Stops one subagent (and those it started) at once, with the commands it's running; the agent
 * that started it, the chat's reply and every other chat carry on. Done on the device the chat
 * runs on, where the agent is.
 */
export const stopAgent = engineSync('stopAgent', whereItRuns('stopAgent', (conversationId: string, key: string) => {
  agentIn(conversationId, key)?.controller.abort();
}, 'tell'));

/** Has a subagent stop working and report from what it has. */
export const answerAgentNow = engineSync('answerAgentNow', whereItRuns('answerAgentNow', (conversationId: string, key: string) => {
  const rt = agentIn(conversationId, key);
  if (!rt || rt.wrapUp || rt.controller.signal.aborted) return;
  rt.wrapUp = true;
  rt.run.answerNow = true;
  publish(rt, true);
  rt.stepController.abort();
  for (const child of rt.active.values()) child.controller.abort();
}, 'tell'));

// ---- Calls in a step ---------------------------------------------------------------------------

/**
 * Runs a response's tool calls: one at a time, as calls in a batch often depend on each other,
 * except spawn_agent calls next to each other, which run together. `hold` is the slot of the
 * agent making them, given up while its subagents work.
 */
export async function runToolCalls<T extends { name: string }>(
  calls: T[],
  run: (call: T) => Promise<void>,
  opts: { signal: AbortSignal; hold?: Hold }
) {
  for (let i = 0; i < calls.length; ) {
    if (opts.signal.aborted) break;
    if (calls[i].name !== SPAWN_AGENT) {
      await run(calls[i++]);
      continue;
    }
    let end = i;
    while (end < calls.length && calls[end].name === SPAWN_AGENT) end++;
    const group = calls.slice(i, end);
    i = end;
    opts.hold?.give();
    try {
      await Promise.all(group.map(run));
    } finally {
      // Taken back even after "report now", for the report; only stopping the agent ends its hold.
      if (opts.hold) await opts.hold.take().catch(() => {});
    }
  }
}

// ---- A subagent's run --------------------------------------------------------------------------

const ELIDED = '[Output elided to save context. Run the tool again if you need it.]';

/** Characters of history, roughly as the model reads it. */
function sizeOf(content: ContentPart[]) {
  let n = 0;
  for (const p of content) {
    if (p.type === 'text' || p.type === 'thought') n += p.text.length;
    else if (p.type === 'tool') n += JSON.stringify(p.input).length + (p.output?.length ?? 0) + (p.images?.length ?? 0) * 3000;
  }
  return n / CHARS_PER_TOKEN;
}

/**
 * Over `trigger` tokens, swaps the oldest tool outputs (the newest stays) for a note until it's
 * down to `target`. Returns whether anything was left out.
 */
function trim(rt: Runtime, trigger: number, target: number) {
  if (sizeOf(rt.content) <= trigger) return false;
  const tools = rt.content.flatMap((p, i) => (p.type === 'tool' && p.output && p.output !== ELIDED ? [i] : []));
  let changed = false;
  rt.content = [...rt.content];
  for (const i of tools.slice(0, -1)) {
    if (sizeOf(rt.content) <= target) break;
    const p = rt.content[i] as ToolPart;
    rt.content[i] = { ...p, output: ELIDED, images: undefined };
    changed = true;
  }
  return changed;
}

/** The report: the text of its last response, without inline thinking. */
function reportOf(content: ContentPart[]) {
  return messageText({ content })
    .replace(/<think>[\s\S]*?(<\/think>|$)/g, '')
    .replace(/<note>[\s\S]*?<\/note>/g, '')
    .trim();
}

type Picked = { endpoint: Endpoint; model: string };

async function work(rt: Runtime, picked: Picked, prompt: string, depth: number, hold: Hold): Promise<ToolOutcome> {
  const { endpoint, model } = picked;
  const settings = useSettings.getState();
  const apiKey = (await apiKeys.get(endpoint.id)) ?? undefined;
  // On-device models only get tools when they're turned on for the model, as in chats.
  const tools = endpoint.type !== 'local' || localToolsOn(model) ? availableTools(rt.conversationId, { agentDepth: depth, asks: rt.asks !== undefined }) : [];
  const system = subagentSystemPrompt(rt.conversationId, depth);
  const effort = resolveEffort(settings, { endpointId: endpoint.id, model });
  const budget = resolveBudget(endpoint, model);
  const { compression } = settings;
  // In real tokens of the whole request; see lib/contextSize.
  const limits = compressionLimits(endpoint, model, budget, compression);
  // What goes with every request besides its work: the system prompt, tools and brief.
  const overhead = tokensOf(system ?? '') + (tools.length ? tokensOf(JSON.stringify(tools)) : 0) + tokensOf(prompt);
  // The size of its work at which the request would really be `real` tokens.
  const workAt = (real: number) => Math.max(0, estimateFor(rt.id, model, real) - overhead);
  // Its history: the brief, then its work, split where messages from the agent above came in.
  const history = (): Message[] => {
    const at = (m: Runtime['inbox']) => m.map((x) => `[Message from ${x.fromChild ? `your subagent ${x.fromChild}, not the user` : 'the agent that started you'}]\n${x.text}`).join('\n\n');
    const groups = new Map<number, Runtime['inbox']>();
    for (const m of rt.run.messages ?? []) groups.set(m.at, [...(groups.get(m.at) ?? []), m]);
    const early = groups.get(0);
    const turns: Message[] = [
      { id: `${rt.id}-brief`, role: 'user', content: [{ type: 'text', text: early ? `${prompt}\n\n${at(early)}` : prompt }], createdAt: rt.run.startedAt, status: 'done' },
    ];
    let from = 0;
    for (const [index, msgs] of [...groups.entries()].filter(([i]) => i > 0).sort((a, b) => a[0] - b[0])) {
      turns.push({ id: `${rt.id}-a${index}`, role: 'assistant', content: rt.content.slice(from, index), createdAt: rt.run.startedAt, status: 'done' });
      turns.push({ id: `${rt.id}-m${index}`, role: 'user', content: [{ type: 'text', text: at(msgs) }], createdAt: rt.run.startedAt, status: 'done' });
      from = index;
    }
    turns.push({ id: `${rt.id}-reply`, role: 'assistant', content: rt.content.slice(from), createdAt: rt.run.startedAt, status: 'streaming' });
    return turns;
  };
  // Messages from the parent and children join its history between steps.
  const readInbox = () => {
    if (!rt.inbox.length) return false;
    const sentAt = Date.now();
    rt.run = { ...rt.run, messages: [...(rt.run.messages ?? []), ...rt.inbox.map((m) => ({ at: rt.content.length, ...m, sentAt }))] };
    rt.inbox = [];
    publish(rt);
    return true;
  };
  const base64Cache = new Map<string, string | null>();
  const readBase64 = async (file: string) => {
    if (!base64Cache.has(file)) base64Cache.set(file, await readAttachmentBase64(file).catch(() => null));
    return base64Cache.get(file)!;
  };
  const wire = { endpointType: endpoint.type, mediaInputs: modelMediaInputs(endpoint, optionsForModel(endpoint, model)), withTools: tools.length > 0, tagged: false, readBase64 };
  const files = rt.files;
  const drafts = new Map<number, { draft: ToolCallDraft; partId: string }>();
  let thinkingSince = 0;
  const thoughtDone = () => {
    if (!thinkingSince) return;
    const ms = Date.now() - thinkingSince;
    thinkingSince = 0;
    const at = rt.content.findLastIndex((p) => p.type === 'thought');
    rt.content = rt.content.map((p, i) => (i === at ? { ...p, ms } : p));
  };
  const show = () => {
    if (drafts.size) {
      rt.content = withDrafts(
        rt.content,
        [...drafts.values()].map(({ draft, partId }) => ({ type: 'tool', id: partId, name: draft.name, input: draftInput(draft.args), status: 'writing' }))
      );
    }
    publish(rt);
  };

  let reportFrom = 0;
  let interrupted: string | undefined;
  // After a response cut off mid-thinking (see lib/cutThinking).
  let carried: string | undefined;
  let cutThoughts = 0;
  for (let step = 1; ; step++) {
    if (rt.controller.signal.aborted) throw new Error('Stopped');
    trim(rt, workAt(limits.trigger), workAt(limits.target));
    const received = readInbox();
    const final = rt.wrapUp;
    rt.stepController = new AbortController();
    const signal = final ? rt.controller.signal : rt.stepController.signal;
    const before = rt.content.length;
    const taken = new Set(rt.content.flatMap((p) => (p.type === 'tool' ? [p.id] : [])));
    let sentAt = Date.now();
    let firstChunkAt = 0;
    let chars = 0;
    let streamed = false;
    let watch = new ThinkingWatch();
    const chunk = (n: number) => {
      streamed = true;
      firstChunkAt ||= Date.now();
      chars += n;
      show();
    };
    let result: StreamResult | undefined;
    // Ran into the end of the context window, and leaving out more couldn't make room.
    let windowFull = false;
    for (let attempt = 0; ; attempt++) {
      try {
        const asked = await buildWire(unitsOf(history()), [], wire);
        const messages = carried ? withRequest(asked, carried) : asked;
        const estimate = overhead + sizeOf(rt.content) + (carried ? tokensOf(carried) : 0);
        sentAt = Date.now();
        // Raced against its signal, so Stop and Report now don't wait on a provider slow to notice.
        result = await untilAborted(getAdapter(endpoint.type).stream({
          endpoint,
          apiKey,
          model,
          effort: (final || cutThoughts > 1) && effort ? (endpoint.efforts?.[model]?.[0] ?? effort.level) : effort?.level,
          system,
          tools: tools.length ? tools : undefined,
          cacheKey: `${rt.conversationId}:agent:${depth}`,
          messages: final ? withRequest(messages, ANSWER_NOW) : messages,
          signal,
          onToken: (token) => {
            if (signal.aborted) return;
            watch.onToken(token);
            thoughtDone();
            // Do not merge text across an intervening message boundary.
            rt.content = received && rt.content.length === before
              ? [...rt.content, { type: 'text', text: token, at: Date.now() }]
              : withText(rt.content, token);
            chunk(token.length);
          },
          onReasoning: (token) => {
            if (signal.aborted) return;
            watch.onReasoning(token);
            thinkingSince ||= Date.now();
            rt.content = withReasoning(rt.content, token);
            chunk(token.length);
          },
          onToolDraft: (draft) => {
            if (signal.aborted) return;
            thoughtDone();
            const partId = drafts.get(draft.index)?.partId ?? (taken.has(draft.id) ? `${draft.id}_${uid()}` : draft.id);
            drafts.set(draft.index, { draft, partId });
            chunk(0);
          },
        }), signal);
        recordMeasure(rt.id, model, estimate, result.usage?.input);
        if (cutOff(result, endpoint, model) !== 'context') break;
        // Cut off by the end of the window: what it wrote goes, and it's asked again with less.
        thoughtDone();
        if (attempt >= 3 || rt.controller.signal.aborted || !trim(rt, 0, sizeOf(rt.content) / 2)) {
          windowFull = true;
          break;
        }
        drafts.clear();
        rt.content = rt.content.slice(0, before);
        result = undefined;
        streamed = false;
        firstChunkAt = chars = 0;
        watch = new ThinkingWatch();
        publish(rt);
      } catch (e) {
        // Cut short to report now; the report follows as the next response.
        if (!final && rt.wrapUp && !rt.controller.signal.aborted) break;
        // Over the model's real window: leave out more and try again.
        const retry = attempt < 3 && !streamed && !rt.controller.signal.aborted && isOverflow(e) && trim(rt, 0, sizeOf(rt.content) / 2);
        if (!retry) throw e;
      }
    }
    if (rt.controller.signal.aborted) throw new Error('Stopped');
    thoughtDone();
    const drafted = new Map([...drafts.values()].map((d) => [d.draft.id, d.partId]));
    drafts.clear();
    rt.content = rt.content.filter((p) => !isDraft(p));
    if (!result) {
      // The step's thoughts stay; text the report will replace goes.
      rt.content = rt.content.filter((p, i) => i < before || p.type !== 'text');
      publish(rt);
      continue;
    }

    const toolChars = result.toolCalls.reduce((n, c) => n + c.name.length + JSON.stringify(c.input).length, 0);
    const stats = stepStats(result.usage, chars + toolChars, firstChunkAt ? Date.now() - firstChunkAt : 0);
    if (stats) rt.run.steps = [...(rt.run.steps ?? []), { ...stats, at: sentAt, took: Date.now() - sentAt, ...(firstChunkAt ? { wait: firstChunkAt - sentAt } : {}) }];
    if (windowFull) {
      reportFrom = before;
      interrupted = 'Stopped: its context window is full';
      break;
    }
    const cut = cutOff(result, endpoint, model);
    if (cut === 'output' && !result.toolCalls.length) {
      const thoughts = watch.unfinished();
      if (thoughts != null && !final && cutThoughts < THINKING_RETRIES) {
        if (watch.inline) rt.content = withText(rt.content, CLOSE_THINKING);
        carried = continueThinking(thoughts);
        cutThoughts++;
        publish(rt);
        continue;
      }
      reportFrom = before;
      interrupted = OUTPUT_CUT_OFF;
      break;
    }
    carried = undefined;
    cutThoughts = 0;
    if (!final && !result.toolCalls.length && rt.active.size && !rt.inbox.length) {
      remindParent(rt.active.values());
      if (!rt.inbox.length) await waitForMail(rt, hold, signal);
      continue;
    }
    // A message that came in while it was finishing gets read, and answered, first.
    if (!final && !result.toolCalls.length && rt.inbox.length) continue;
    if (final || !tools.length || !result.toolCalls.length) {
      reportFrom = before;
      if (final && !reportOf(rt.content.slice(before))) interrupted = 'Stopped without a report';
      break;
    }
    const { maxSteps } = useSettings.getState();
    if (maxSteps && step >= maxSteps) {
      reportFrom = before;
      interrupted = `Stopped after ${maxSteps} rounds of tool calls`;
      break;
    }

    const stepId = uid();
    const { toolCalls, thinking, reasoningField } = result;
    const calls = toolCalls.map((c, i): ToolPart => ({
      type: 'tool',
      // Steps run side by side, and an answer finds its question by the call's id, which some
      // providers only number within a response.
      id: rt.asks !== undefined && c.name === 'ask_user' ? `${c.id}_${uid()}` : (drafted.get(c.id) ?? (taken.has(c.id) ? `${c.id}_${uid()}` : c.id)),
      name: c.name,
      input: c.input,
      status: 'running',
      step: stepId,
      ...(c.signature ? { signature: c.signature } : {}),
      ...(i === 0 && thinking ? { thinking } : {}),
      ...(i === 0 && reasoningField ? { reasoningField } : {}),
    }));
    rt.content = [...rt.content, ...calls];
    publish(rt);
    const settle = (call: ToolPart, patch: Partial<ToolPart>) => {
      rt.content = rt.content.map((p) => (p.type === 'tool' && p.id === call.id ? { ...p, ...patch } : p));
      publish(rt);
    };
    await runToolCalls(
      calls,
      async (call) => {
        if (signal.aborted) {
          settle(call, { status: 'error', output: 'Not run: asked to report now.' });
          return;
        }
        if (cut === 'output' && '_raw' in call.input) {
          settle(call, { status: 'error', output: CALL_CUT_OFF });
          return;
        }
        const started = Date.now();
        // Others may work while this one waits for the user.
        const asking = rt.asks !== undefined && call.name === 'ask_user';
        if (asking) hold.give();
        const outcome = await executeTool(call, {
          signal,
          conversationId: rt.conversationId,
          messageId: rt.messageId,
          step: stepId,
          budget,
          agent: { id: rt.id, depth, ...(rt.asks === undefined ? {} : { asks: { runId: rt.messageId, workflow: rt.asks } }) },
          // An ask goes with this agent's work, on the spawn_agent call. A workflow step's agents
          // report to the run, which doesn't take permission requests.
          ...(underWorkflow(rt) ? { unattended: true } : { onApproval: (approval) => settle(call, { approval }) }),
        });
        if (asking) await hold.take().catch(() => {});
        for (const f of outcome.files ?? []) files.add(f);
        settle(call, {
          status: outcome.isError ? 'error' : 'done',
          output: outcome.output,
          durationMs: Date.now() - started,
          ...(outcome.images?.length ? { images: outcome.images } : {}),
          ...(outcome.files?.length ? { files: outcome.files } : {}),
          ...(outcome.sources?.length ? { sources: outcome.sources } : {}),
        });
      },
      { signal, hold }
    );
    if (rt.controller.signal.aborted) throw new Error('Stopped');
    if (rt.waiting && !signal.aborted) await waitForMail(rt, hold, signal);
    // Calls cut off by "report now" stay as not run.
    rt.content = rt.content.map((p) =>
      p.type === 'tool' && p.status === 'running' ? { ...p, status: 'error', output: 'Not run: asked to report now.' } : p
    );
  }

  const report = reportOf(rt.content.slice(reportFrom)) || reportOf(rt.content);
  const touched = [...files];
  const output = [
    report || 'The subagent finished without writing a report.',
    interrupted && `[${interrupted}.]`,
    touched.length && `Files it created or changed: ${touched.join(', ')}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  return { output: clip(output), files: touched, isError: !report };
}

/** What a workflow step's agent gets in place of an answer from an agent above it. */
const NO_AGENT_ABOVE =
  'There is no agent above you in this run: it is a step of a workflow, and nothing you send is waited on. Decide what the brief leaves open yourself and say in your report what you chose; if what it leaves open matters and is hard to undo, stop short of it and start your report with "FAILED:" and the question you would have asked.';

/** The same where it may ask the user instead. */
const ASK_THE_USER = 'There is no agent above you in this run: it is a step of a workflow. Ask the user with ask_user if this is theirs to decide; otherwise decide it yourself and say in your report what you chose.';

/** The work itself: the slot, the loop, and the outcome of whatever ended it. */
async function agentLife(rt: Runtime, chosen: Picked, prompt: string, depth: number): Promise<ToolOutcome> {
  const hold = new Hold(chosen.endpoint.type === 'local', rt.controller.signal);
  const parent = rt.parent;
  let outcome: ToolOutcome;
  try {
    await hold.take();
    rt.run = { ...rt.run, status: 'running', startedAt: Date.now() };
    publish(rt, true);
    outcome = await work(rt, chosen, prompt, depth, hold);
    rt.run = { ...rt.run, status: outcome.isError ? 'error' : 'done', ...(outcome.isError ? { error: 'No report' } : {}) };
  } catch (e) {
    rt.content = interruptContent(rt.content);
    const sofar = reportOf(rt.content);
    if (rt.controller.signal.aborted) {
      rt.run = { ...rt.run, status: 'stopped' };
      const why = rt.orphaned
        ? 'The subagent was stopped when the reply ended.'
        : parent?.controller.signal.aborted || parent?.wrapUp
          ? 'The subagent was stopped along with your step.'
          : 'The user stopped this subagent before it finished.';
      outcome = { output: clip(sofar ? `${why} What it had written so far:\n\n${sofar}` : why), isError: true };
    } else {
      const error = e instanceof Error ? e.message : String(e);
      rt.run = { ...rt.run, status: 'error', error };
      outcome = { output: clip(`The subagent failed: ${error}${sofar ? `\n\nWhat it had written so far:\n\n${sofar}` : ''}`), isError: true };
    }
  } finally {
    hold.give();
  }
  rt.run = { ...rt.run, report: outcome.output };
  return outcome;
}

/** Frees what a finished run held: its own subagents, its place in the tables, its observer. */
function agentDone(rt: Runtime, chosen: Picked) {
  for (const child of rt.active.values()) child.controller.abort();
  rt.run = { ...rt.run, finishedAt: Date.now(), answerNow: undefined };
  publish(rt, true);
  running.delete(rt.key);
  byId.delete(rt.id);
  forgetMeasure(rt.id);
  forgetAgent(observerFor(rt.conversationId, rt.id));
  if (isSubscriptionType(chosen.endpoint.type)) {
    const usage = useSubscriptionUsage.getState();
    const accountId = usage.lastUsedAccount[chosen.endpoint.id];
    void usage.refresh(chosen.endpoint, { force: true, ...(accountId ? { accountId } : {}) });
  }
}

/** The model to run a subagent on, as it was asked for, or as the settings set it. */
function chooseModel(conversationId: string, asked: string): { chosen: Picked } | { refused: string } {
  if (asked) {
    const choices = agentChoices();
    const choice = choices.find((c) => c.key === asked) ?? choices.find((c) => c.ref.model === asked);
    if (!choice) {
      return {
        refused: choices.length
          ? `There's no model "${asked}" to pick. Pick one of ${choices.map((c) => c.key).join(', ')}, or leave model out for the default.`
          : 'Models can’t be picked for subagents here: leave model out.',
      };
    }
    return { chosen: { endpoint: choice.endpoint, model: choice.ref.model } };
  }
  const own = defaultAgentModel(conversationId);
  return own ? { chosen: own } : { refused: 'There’s no model for subagents: the chat’s model and the default subagent model are gone.' };
}

/** One subagent's runtime and its run, before anything is started: see `spawn` and `runWorkflowAgent`. */
type AgentStart = {
  conversationId: string;
  /** The reply, or the workflow run, its progress is reported against. */
  messageId: string;
  /** The spawn_agent call, or the graph step, it belongs to. */
  callId: string;
  prompt: string;
  description: string;
  chosen: Picked;
  depth: number;
  handle: string;
  parent?: Runtime;
  /** A workflow step's agent: the runner awaits its report, so it never reaches a chat. */
  isolated?: boolean;
  asks?: string;
  onRun?: Runtime['onRun'];
};

/** Builds the runtime, puts it in the tables, and hands back its run and its cleanup. */
function makeAgent(o: AgentStart) {
  const { chosen, parent } = o;
  const controller = new AbortController();
  const rt: Runtime = {
    id: uid(),
    key: parent ? `${parent.key}/${o.callId}` : agentKey(o.messageId, [o.callId]),
    conversationId: o.conversationId,
    messageId: o.messageId,
    callId: o.callId,
    parent,
    run: {
      endpointId: chosen.endpoint.id,
      model: chosen.model,
      depth: o.depth,
      description: o.description,
      status: 'queued',
      startedAt: Date.now(),
      background: true,
      handle: o.handle,
    },
    content: [],
    children: new Map(),
    controller,
    stepController: new AbortController(),
    wrapUp: false,
    timer: null,
    active: new Map(),
    waiting: false,
    files: new Set(),
    handle: o.handle,
    inbox: [],
    orphaned: false,
    isolated: o.isolated,
    asks: o.asks,
    onRun: o.onRun,
  };
  running.set(rt.key, rt);
  byId.set(rt.id, rt);
  // A child outlives the step that launched it, but not the parent run.
  controller.signal.addEventListener('abort', () => {
    rt.stepController.abort();
    for (const child of rt.active.values()) child.controller.abort();
  });
  publish(rt, true);
  return {
    rt,
    /** The work itself, started here and waited on by the caller; it settles with a report either way. */
    life: () => agentLife(rt, chosen, o.prompt, o.depth),
    finish: () => agentDone(rt, chosen),
  };
}

async function spawn(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  if (!prompt) return { output: 'Pass prompt: the complete brief for the subagent.', isError: true };
  const description = (typeof input.description === 'string' && input.description.trim()) || firstLine(prompt).slice(0, 60) || 'Subagent';
  const depth = (ctx.agent?.depth ?? 0) + 1;

  const pick = chooseModel(ctx.conversationId, typeof input.model === 'string' ? input.model.trim() : '');
  if ('refused' in pick) return { output: pick.refused, isError: true };
  const chosen = pick.chosen;

  const parent = ctx.agent ? byId.get(ctx.agent.id) : undefined;
  if (ctx.agent && (!parent || parent.conversationId !== ctx.conversationId || parent.wrapUp || parent.controller.signal.aborted)) {
    return { output: 'Parent is no longer working.', isError: true };
  }
  const working = parent ? parent.active : boxOf(ctx.conversationId).working;
  let handle = '';
  do handle = `agent-${Math.random().toString(36).slice(2, 6)}`;
  while (working.has(handle));
  const { rt, life, finish } = makeAgent({ conversationId: ctx.conversationId, messageId: ctx.messageId, callId: ctx.callId, prompt, description, chosen, depth, handle, parent });

  working.set(handle, rt);
  void life().then((outcome) => {
    working.delete(handle);
    finish();
    if (parent) for (const file of outcome.files ?? []) parent.files.add(file);
    notifyParent(rt, outcome.output);
    if (rt.orphaned && !parent) changed(boxOf(rt.conversationId));
  });
  return {
    output: `Started subagent ${handle} ("${description}") in the background on ${chosen.model}. Its messages and final report arrive automatically. Answer questions with message_agent.`,
  };
}

/** What one agent step of a workflow ends with. */
export type AgentStepRun = { status: 'done' | 'error' | 'stopped'; output: string; files: string[] };

/**
 * One agent step of a workflow: the same subagent `spawn_agent` gives — a fresh context with only the
 * brief, its own tool loop and model, the chat's workspace and the app's slots and limits — run so it
 * can be waited for instead of reported. Nothing of it is left in the chat's report box; there is no
 * agent above it to ask, so a question comes back answered as "decide it yourself" (or "ask the
 * user", where the workflow's agents may); and the run's
 * signal stopping it stops it and every subagent it started, at once, with their commands.
 */
export async function runWorkflowAgent(o: {
  conversationId: string;
  /** The workflow run its progress is reported against. */
  runId: string;
  /** The step of the graph it is: a retry of the run gets a fresh one. */
  stepId: string;
  title: string;
  prompt: string;
  model?: string;
  /** Set when it may ask the user: the workflow's name, for the notification. */
  asks?: string;
  /** Its work as it goes, with the key to stop it by. */
  onRun?: (key: string, run: AgentRun) => void;
  signal: AbortSignal;
}): Promise<AgentStepRun> {
  const pick = chooseModel(o.conversationId, typeof o.model === 'string' ? o.model.trim() : '');
  if ('refused' in pick) throw new Error(pick.refused);
  const { rt, life, finish } = makeAgent({
    conversationId: o.conversationId,
    messageId: o.runId,
    callId: `${o.stepId}_${uid()}`,
    prompt: o.prompt,
    description: o.title.trim() || 'Workflow step',
    chosen: pick.chosen,
    // A step's agent counts as a subagent of the chat, so it gets the subagent tools — which is what
    // keeps a workflow from starting another workflow inside itself.
    depth: 1,
    handle: `step-${o.stepId}`,
    isolated: true,
    asks: o.asks,
    onRun: o.onRun,
  });
  const stop = () => rt.controller.abort();
  if (o.signal.aborted) stop();
  else o.signal.addEventListener('abort', stop, { once: true });
  const settled = life();
  // Frees it whenever it winds down, including after the runner stopped waiting on it.
  void settled.finally(() => {
    o.signal.removeEventListener('abort', stop);
    finish();
  });
  let outcome: ToolOutcome;
  try {
    outcome = await untilAborted(settled, o.signal);
  } catch (e) {
    return { status: 'stopped', output: e instanceof Error ? e.message : String(e), files: [] };
  }
  const status: AgentStepRun['status'] = rt.run.status === 'stopped' ? 'stopped' : outcome.isError ? 'error' : 'done';
  return { status, output: outcome.output, files: outcome.files ?? [] };
}

setAgentRunner(spawn, messageAgent, listWorking);

// ---- Reading runs back ---------------------------------------------------------------------------

/** A subagent found in a reply, with the key to stop it by and the agents it started. */
export type AgentNode = { key: string; part: ToolPart & { agent: AgentRun }; children: AgentNode[] };

/** The subagents in some content, as a tree; `base` is the key of the agent (or reply) it belongs to. */
export function agentTree(content: ContentPart[], base: string): AgentNode[] {
  return content.flatMap((p): AgentNode[] => {
    if (p.type !== 'tool' || p.name !== SPAWN_AGENT || !p.agent) return [];
    const key = `${base}/${p.id}`;
    return [{ key, part: p as AgentNode['part'], children: agentTree(p.agent.content, key) }];
  });
}

/**
 * An agent's run as it should show: one the app lost track of (closed mid-run) counts as stopped.
 * Agents only work while the chat's reply does (`chatWorking`, when known); one a subagent waited
 * on is over once its call is.
 */
export function shownStatus(part: ToolPart & { agent: AgentRun }, chatWorking?: boolean): AgentRun['status'] {
  const s = part.agent.status;
  if (s !== 'running' && s !== 'queued') return s;
  if (chatWorking === false) return 'stopped';
  if (!part.agent.background && (part.status === 'done' || part.status === 'error')) return 'stopped';
  return s;
}
