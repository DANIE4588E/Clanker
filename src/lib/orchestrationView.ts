import { HANDOFF, type Role } from './orchestration';
import { foldParts, type Snapshot } from './streamParts';
import type { ContentPart, ToolPart } from './providers';

/** The run's own names, so the work view imports them from here rather than from the engine. */
export { HANDOFF };
export type { Role };

/**
 * What the work view shows about the planner/executor run behind a reply: which role did which
 * stretch, on which model, and why the work changed hands (see lib/orchestration and the
 * `orchestration` field and step attribution on a message, in store/chats).
 *
 * Everything here is read-only and pure, over a reply's own parts and numbers, so it costs one pass
 * when they change rather than per streamed token, and it says nothing about a reply no orchestrator
 * ran. The reply's fields are taken loosely (and its steps as `AttributedStep`), so this keeps
 * working with replies saved before any of it was recorded.
 */

/** What a reply is running under right now (Message.orchestration). */
export type OrchestrationState = {
  role: Role;
  model: string;
  reason: string;
  /** The orchestrator the chat picked (e.g. "Demo Duo") — a pair's name, never a role's. */
  name?: string;
};

/** One model response's numbers, read for who made them (StepStats in store/chats). */
export type AttributedStep = { model?: string; endpointId?: string; role?: Role; reason?: string };

/** The parts of a reply this module reads (a Message satisfies it). */
export type ActorReply = {
  content: ContentPart[];
  steps?: readonly AttributedStep[];
  model?: string;
  orchestration?: OrchestrationState;
};

/** One role's stretch of a reply, as the work view puts it. */
export type Phase = {
  role: Role;
  /** Who it says: the role's own label, "Planner" or "Executor". */
  name: string;
  /** The model running it, already made into a name to show (see the `modelLabel` argument). */
  model?: string;
  /** Why the work came to this role, in the orchestrator's few words. */
  reason?: string;
  /** The handoff call that started it; absent on the reply's first phase. */
  from?: ToolPart;
};

export const ROLE_LABEL: Record<Role, string> = { planner: 'Planner', executor: 'Executor' };
const OTHER: Record<Role, Role> = { planner: 'executor', executor: 'planner' };

/** A reply's current run, or nothing for one that never had one (see Message.orchestration). */
export const orchestrationOf = (reply: { orchestration?: OrchestrationState }) => reply.orchestration;

/** The model a response ran on: the one recorded with it, else the reply's. */
export const stepModel = (step: AttributedStep, replyModel?: string) => step.model ?? replyModel;

/** Whether a part is the orchestrator's handoff call. */
export const isHandoff = (part: ContentPart): part is ToolPart =>
  part.type === 'tool' && part.name === HANDOFF;

/** A handoff that moved the work. One refused, still being written or never run didn't move it. */
export const transferred = (part: ToolPart) => part.status === 'done';

const handoffSnapshots = new WeakMap<ContentPart, Snapshot<ToolPart[]>>();

/**
 * The handoff calls of a reply, read off its parts as they fold (see lib/streamParts): a long reply
 * renders again with every streamed token, and its calls only ever grow at the end.
 */
export function streamedHandoffs(content: ContentPart[]): ToolPart[] {
  return foldParts<ContentPart, ToolPart[]>(
    content,
    handoffSnapshots,
    () => [],
    (s) => s.slice(),
    (out, part) => {
      if (isHandoff(part)) out.push(part);
    }
  );
}

/** Consecutive responses made by one role, oldest first, each keeping what the first of them said. */
function roleRuns(steps: readonly AttributedStep[]): AttributedStep[] {
  const runs: AttributedStep[] = [];
  for (const step of steps) {
    if (!step.role) continue;
    const last = runs[runs.length - 1];
    if (last && last.role === step.role) {
      if (!last.model && step.model) last.model = step.model;
      if (!last.reason && step.reason) last.reason = step.reason;
      continue;
    }
    runs.push({ ...step });
  }
  return runs;
}

/**
 * The roles that worked on a reply, oldest first: one phase per stretch between handoffs. The
 * reply's steps say what ran each stretch when they carry the role; without that the roles
 * alternate back from the one the reply is on now, since every handoff passes the work to the other.
 * Empty for a reply no orchestrator ran, so the work view shows nothing extra.
 */
export function phasesOf(reply: ActorReply, modelLabel: (model: string) => string = (m) => m): Phase[] {
  const handoffs = streamedHandoffs(reply.content).filter(transferred);
  const runs = roleRuns(reply.steps ?? []);
  const now = reply.orchestration;
  if (!handoffs.length && !runs.length && !now) return [];
  // A review the orchestrator starts itself changes the role without a call, so the steps can
  // describe more stretches than the calls do; whichever is longer is the run of the reply.
  const count = Math.max(handoffs.length + 1, runs.length);
  const current = now?.role ?? runs[runs.length - 1]?.role ?? 'planner';
  const out: Phase[] = [];
  for (let i = 0; i < count; i++) {
    const run = runs.length === count ? runs[i] : undefined;
    const role: Role = run?.role ?? ((count - 1 - i) % 2 === 0 ? current : OTHER[current]);
    let model = run?.model;
    if (!model && i === count - 1) model = now?.model;
    if (!model && i === 0) model = reply.model;
    const reason = run?.reason ?? (i === count - 1 ? now?.reason : undefined);
    out.push({
      role,
      // The role, always: what an orchestrator is called ("Demo Duo") names the pair, not who is
      // working, and saying it here reads as though it were a role.
      name: ROLE_LABEL[role],
      ...(model ? { model: modelLabel(model) } : {}),
      ...(reason ? { reason } : {}),
      ...(handoffs[i - 1] ? { from: handoffs[i - 1] } : {}),
    });
  }
  return out;
}

/** The phase the work view leads with: what the reply is on, or ended on. */
export const lastPhase = (phases: Phase[]): Phase | undefined => phases[phases.length - 1];

/** One phase in a line: "Executor · Composer · Executing plan". */
export function phaseText(phase: Phase, withReason = true): string {
  return [phase.name, phase.model, withReason && phase.reason].filter(Boolean).join(' · ');
}

/**
 * The whole run in a line: "Planner · GPT-5.2 → Executor · Composer". A model is said once when two
 * stretches ran on it. Worth showing only when the work changed hands, so a caller checks
 * `phases.length > 1` (see the work view's line in MessageBubble).
 */
export function phaseChain(phases: Phase[]): string {
  let before: string | undefined;
  return phases
    .map((p) => {
      const model = p.model && p.model !== before ? p.model : undefined;
      before = p.model;
      return [p.name, model].filter(Boolean).join(' · ');
    })
    .join(' → ');
}

/** What a handoff call says in the work view: who took the work, on what, and why. */
export function handoffText(phase: Phase | undefined, part: ToolPart): string {
  // A refused call never moved the work, so it starts no phase of its own.
  if (part.status === 'error') return 'Handoff refused';
  const gone = transferred(part);
  if (!phase) return gone ? 'Handed over the work' : 'Handing over the work';
  return [`${gone ? 'Handed' : 'Handing'} to ${phase.name}`, phase.model, phase.reason].filter(Boolean).join(' · ');
}

/** The handover's own words: what the planner handed over or the executor reported back. */
export function handoffSummary(part: ToolPart): string {
  const summary = part.input?.summary;
  return typeof summary === 'string' ? summary.trim() : '';
}

/** The phase a handoff call started, if it started one. */
export const phaseAfter = (phases: Phase[], part: ToolPart) => phases.find((p) => p.from === part);
