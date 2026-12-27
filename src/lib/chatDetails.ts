import type { CompressionBlock, Conversation, Message, StepStats } from '@/store/chats';
import { withAbsorbed } from './context';
import type { Role } from './orchestration';
import type { AgentRun, ContentPart, ToolPart } from './providers/types';

/**
 * What the Details tab shows about a chat, worked out from what its replies recorded: the size of
 * every request, how much of it was cached, where the time went, and when history was compressed.
 * Everything here is pure, over the version of the chat on screen.
 */

/** One request to the model, where the server said how big it was. */
export type RequestPoint = {
  input: number;
  /** Tokens of `input` the server had cached; unset where it doesn't say. */
  cached?: number;
  tokens: number;
  model?: string;
  /** Which of an Orchestrator's two models sent it. */
  role?: Role;
  /** That Orchestrator's name. */
  orchestrator?: string;
  /** The first request after the chat was moved to another model or Orchestrator. */
  switched?: true;
  /** When it was sent, or for older replies when the reply began. */
  at: number;
  /** Until its first token, and all of it, in ms; unset on replies from before that was recorded. */
  wait?: number;
  took?: number;
  /** Compressions made since the request before it. */
  folds: Compression[];
};

export type Compression = {
  at: number;
  by: 'app' | 'model' | 'you';
  /** Estimated tokens it freed, where that was recorded. */
  saved?: number;
};

export type ToolUse = { label: string; calls: number; failed: number; ms: number };

export type ModelUse = {
  model: string;
  responses: number;
  input: number;
  tokens: number;
  /** Tokens per second, and the cached share of its input; unset where nothing was reported. */
  speed?: number;
  cacheHit?: number;
};

/** The numbers of a chat, or of one role or subagent in it. */
export type WorkDetails = {
  points: RequestPoint[];
  compressions: Compression[];
  responses: number;
  input: number;
  tokens: number;
  cached?: number;
  cacheHit?: number;
  /** In ms. `waiting` is up to a response's first token; `you`, questions and approvals. */
  time: { waiting: number; writing: number; tools: number; you: number };
  /** Responses from before the wait was recorded: `time.waiting` leaves theirs out. */
  untimed: number;
  /** The average wait for a first token, in ms. */
  firstToken?: number;
  /** Longest in total first. */
  tools: ToolUse[];
  models: ModelUse[];
};

/** One role's requests and the tool calls it made. */
export type RoleUse = { role: Role; details: WorkDetails };

/**
 * An Orchestrator the chat ran on, each model it used apart: planner first, and a role given another
 * model along the way has one entry for each.
 */
export type OrchestratorUse = { name?: string; roles: (RoleUse & { model?: string })[] };

/** One subagent. `key` finds it in the Subagents tab (see agentKey in lib/subagents). */
export type AgentUse = {
  key: string;
  part: ToolPart & { agent: AgentRun };
  /** Tokens it sent and wrote itself: subagents it started have their own. */
  tokens: number;
};

export type ChatDetails = WorkDetails & {
  /** Each role over the whole chat, planner first; empty for a chat no Orchestrator worked in. */
  roles: RoleUse[];
  /** Every Orchestrator the chat ran on, the latest used first. */
  orchestrators: OrchestratorUse[];
  /** Every subagent, each followed by those it started. None of the chat's own numbers count them. */
  agents: AgentUse[];
};

type LabelOf = (name: string, input: Record<string, unknown>) => string;
type Reply = Pick<Message, 'role' | 'model' | 'steps' | 'content' | 'createdAt' | 'orchestration'>;

/** Calls that are the user's time from start to end. */
const ASKS = new Set(['ask_user', 'exit_plan_mode']);
const SPAWN = 'spawn_agent';
const ROLES: Role[] = ['planner', 'executor'];

const sum = <T>(list: readonly T[], of: (x: T) => number) => list.reduce((n, x) => n + of(x), 0);

function cacheHit(steps: readonly StepStats[]) {
  const known = steps.filter((s) => s.input && s.cached != null);
  const input = sum(known, (s) => s.input!);
  return input ? { cached: sum(known, (s) => s.cached!), cacheHit: sum(known, (s) => s.cached!) / input } : {};
}

/** Every subagent in some content, nested ones included; `base` is the key of what the content belongs to. */
function agentsIn(content: readonly ContentPart[], base: string): AgentUse[] {
  return content.flatMap((p) => {
    if (p.type !== 'tool' || !p.agent) return [];
    const key = `${base}/${p.id}`;
    const tokens = sum(p.agent.steps ?? [], (s) => (s.input ?? 0) + s.tokens);
    return [{ key, part: p as AgentUse['part'], tokens }, ...agentsIn(p.agent.content, key)];
  });
}

const orchestratorOf = (s: StepStats, m: Reply) => (s.role ? (s.orchestrator ?? m.orchestration?.name) : undefined);

type Actor = { role: Role; model?: string; orchestrator?: string };

/** The replies with only what the actors that `keep` picks did of them. */
function workOf(messages: readonly Reply[], keep: (a: Actor) => boolean): Reply[] {
  return messages.flatMap((m) => {
    const steps = m.steps?.filter((s) => s.role && keep({ role: s.role, model: s.model, orchestrator: orchestratorOf(s, m) }));
    if (!steps?.length) return [];
    // Calls name the model that made them, and all but older ones the role. One that could be
    // another actor's too is left out.
    const actors = new Map<string, Actor & { source: string }>();
    for (const s of m.steps!) {
      if (!s.role) continue;
      const a = { role: s.role, model: s.model, orchestrator: orchestratorOf(s, m), source: JSON.stringify([s.endpointId, s.model]) };
      actors.set(JSON.stringify([a.role, a.orchestrator, a.source]), a);
    }
    const content = m.content.filter((p) => {
      if (p.type !== 'tool' || !p.orchestratorSource) return false;
      const by = [...actors.values()].filter((a) => a.source === p.orchestratorSource && (!p.role || p.role === a.role));
      return by.length > 0 && by.every(keep);
    });
    return [{ ...m, steps, content }];
  });
}

/** Marks where the chat was moved to another model. An Orchestrator passing the work between its two isn't that. */
function markSwitches(points: RequestPoint[]) {
  const on = new Map<string, string | undefined>();
  points.forEach((p, i) => {
    const before = points[i - 1];
    const side = p.role ?? '';
    const moved =
      before &&
      (!before.role !== !p.role ||
        (before.orchestrator && p.orchestrator && before.orchestrator !== p.orchestrator) ||
        (on.has(side) && on.get(side) !== p.model));
    if (moved) {
      p.switched = true;
      on.clear();
    }
    on.set(side, p.model);
  });
}

/** The chat's compressions, oldest first. Blocks made in one go count as one. */
function compressionsOf(blocks: CompressionBlock[] | undefined): Compression[] {
  const byTime = new Map<number, Compression>();
  for (const b of withAbsorbed(blocks)) {
    const c = byTime.get(b.createdAt);
    const by = b.compacted != null ? 'you' : b.auto ? 'app' : 'model';
    if (!c) byTime.set(b.createdAt, { at: b.createdAt, by, ...(b.saved != null ? { saved: b.saved } : {}) });
    else if (b.saved != null) c.saved = (c.saved ?? 0) + b.saved;
  }
  return [...byTime.values()].sort((a, b) => a.at - b.at);
}

type Placed = RequestPoint & { began: number; exact: boolean };

/** Puts each compression on the first request it shows in. */
function placeFolds(points: Placed[], compressions: Compression[]) {
  for (const c of compressions) {
    // The reply it happened in or after, and the first request of the one that followed.
    const last = points.findLastIndex((p) => p.began <= c.at);
    const from = last < 0 ? 0 : points.findIndex((p) => p.began === points[last].began);
    const near = points.slice(from, last + 2);
    const exact = last < 0 || points[last].exact;
    let at = exact ? near.findIndex((p) => p.exact && p.at >= c.at) : -1;
    if (!exact) {
      // Older replies don't say when each request went out: the biggest drop in size is where it was.
      let drop = 0;
      near.forEach((p, i) => {
        const before = points[from + i - 1];
        if (before && before.input - p.input > drop) {
          drop = before.input - p.input;
          at = i;
        }
      });
    }
    if (at >= 0) near[at].folds.push(c);
  }
}

/** `labelOf` groups tool calls: those with the same label are counted together. */
export function chatDetails(conversation: Pick<Conversation, 'messages' | 'compressions'>, labelOf: LabelOf = (name) => name): ChatDetails {
  const { messages } = conversation;
  const compressions = compressionsOf(conversation.compressions);
  const roles = ROLES.flatMap((role): RoleUse[] => {
    const own = workOf(messages, (a) => a.role === role);
    return own.length ? [{ role, details: workDetails(own, compressions, labelOf) }] : [];
  });
  // Put in the order they were last used.
  const used = new Map<string | undefined, Map<string, { role: Role; model?: string }>>();
  for (const m of messages) {
    for (const s of m.steps ?? []) {
      if (!s.role) continue;
      const name = orchestratorOf(s, m);
      const models = used.get(name) ?? new Map();
      used.delete(name);
      used.set(name, models.set(JSON.stringify([s.role, s.model]), { role: s.role, model: s.model }));
    }
  }
  const orchestrators = [...used].reverse().map(([name, models]): OrchestratorUse => ({
    ...(name ? { name } : {}),
    roles: [...models.values()]
      .sort((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role))
      .map((r) => ({
        ...r,
        details: workDetails(workOf(messages, (a) => a.role === r.role && a.model === r.model && a.orchestrator === name), compressions, labelOf),
      })),
  }));
  return {
    ...workDetails(messages, compressions, labelOf),
    roles,
    orchestrators,
    agents: messages.flatMap((m) => (m.role === 'assistant' ? agentsIn(m.content, m.id) : [])),
  };
}

/** The same numbers for one subagent's own work. */
export function agentDetails(run: AgentRun, labelOf: LabelOf = (name) => name): WorkDetails {
  return workDetails([{ role: 'assistant', model: run.model, steps: run.steps, content: run.content, createdAt: run.startedAt }], [], labelOf);
}

function workDetails(messages: readonly Reply[], compressions: Compression[], labelOf: LabelOf): WorkDetails {
  const points: Placed[] = [];
  const all: StepStats[] = [];
  const byModel = new Map<string, StepStats[]>();
  const tools = new Map<string, ToolUse>();
  const time = { waiting: 0, writing: 0, tools: 0, you: 0 };
  const waits: number[] = [];
  let untimed = 0;

  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    for (const s of m.steps ?? []) {
      all.push(s);
      const model = s.model ?? m.model;
      if (model) {
        const list = byModel.get(model);
        if (list) list.push(s);
        else byModel.set(model, [s]);
      }
      if (s.took != null) {
        // One that never streamed a token was all waiting.
        const wait = Math.min(s.wait ?? s.took, s.took);
        time.waiting += wait;
        time.writing += s.took - wait;
        if (s.wait != null) waits.push(s.wait);
      } else {
        untimed++;
        time.writing += s.ms;
      }
      if (!s.input) continue;
      points.push({
        input: s.input,
        ...(s.cached != null ? { cached: Math.min(s.cached, s.input) } : {}),
        tokens: s.tokens,
        ...(model ? { model } : {}),
        ...(s.role ? { role: s.role, orchestrator: orchestratorOf(s, m) } : {}),
        at: s.at ?? m.createdAt,
        ...(s.wait != null ? { wait: s.wait } : {}),
        ...(s.took != null ? { took: s.took } : {}),
        folds: [],
        began: m.createdAt,
        exact: s.at != null,
      });
    }

    const calls = m.content.filter((p): p is ToolPart => p.type === 'tool');
    let side = 0;
    calls.forEach((c, i) => {
      if (c.durationMs == null) return;
      const you = ASKS.has(c.name) ? c.durationMs : Math.min(c.waitedMs ?? 0, c.durationMs);
      const ms = c.durationMs - you;
      time.you += you;
      const label = labelOf(c.name, c.input);
      const use = tools.get(label) ?? { label, calls: 0, failed: 0, ms: 0 };
      tools.set(label, use);
      use.calls++;
      use.ms += ms;
      if (c.status === 'error') use.failed++;
      // Subagents started next to each other run together, so only the longest of them took time.
      const before = calls[i - 1];
      const together = c.name === SPAWN && before?.name === SPAWN && !!c.step && before.step === c.step;
      if (!together) side = 0;
      time.tools += Math.max(0, ms - side);
      side = Math.max(side, ms);
    });
  }

  placeFolds(points, compressions);
  markSwitches(points);

  const models = [...byModel].map(([model, steps]): ModelUse => {
    const timed = steps.filter((s) => s.ms > 0);
    const ms = sum(timed, (s) => s.ms);
    const hit = cacheHit(steps).cacheHit;
    return {
      model,
      responses: steps.length,
      input: sum(steps, (s) => s.input ?? 0),
      tokens: sum(steps, (s) => s.tokens),
      ...(ms ? { speed: (sum(timed, (s) => s.tokens) / ms) * 1000 } : {}),
      ...(hit != null ? { cacheHit: hit } : {}),
    };
  });

  return {
    points: points.map(({ began: _, exact: __, ...p }) => p),
    compressions,
    responses: all.length,
    input: sum(all, (s) => s.input ?? 0),
    tokens: sum(all, (s) => s.tokens),
    ...cacheHit(all),
    time,
    untimed,
    ...(waits.length ? { firstToken: sum(waits, (w) => w) / waits.length } : {}),
    tools: [...tools.values()].sort((a, b) => b.ms - a.ms || b.calls - a.calls),
    models: models.sort((a, b) => b.responses - a.responses),
  };
}

/** "0.4s", "12s", "3m 5s", "1h 20m". */
export function spanText(ms: number) {
  if (ms < 9950) return `${+(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
  return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 60)}h`;
}
