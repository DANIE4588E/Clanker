import type { FlowEdge, FlowGraph, FlowInput, FlowStep, Result, StepContext, StepKind, StepLog, Values, Workflow } from './types';
import { INPUT_NAME, STEP_ID, findRefs, parseRef, renderTemplate, renderValue, resolveExpr } from './refs';

/**
 * Workflow graphs: what is checked before a run, and the runner itself.
 *
 * `validateGraph` takes data that came from anywhere (a sync from another device, a schedule, an
 * edit half-typed in the editor) and says in one line what is wrong with it, so nothing downstream
 * has to defend itself: step and edge shapes, names, references to steps and inputs that exist,
 * branches that make sense, no cycles, and loops that are nested and bounded.
 *
 * `runGraph` walks one graph under a `parallel` limit: a step starts when everything before it has
 * settled, and it runs only when a path reached it (a condition sends one branch and the other side
 * settles as `skipped`). A join waits for every edge into it. A loop runs its nested graph
 * sequentially, over a list or a bounded number of times, and its steps see the steps around them.
 * On the first failure the run stops: the step that failed is logged `error`, the steps running
 * beside it get the abort signal and settle `stopped`, and nothing new starts. A stopped run throws
 * `RunStopped`, a failed one `StepFailure`, so the caller can tell them apart.
 *
 * Every step's result is logged as it goes (see `StepLog`), keyed by its place in the graph, so a
 * retry can be handed the earlier run's logs in `previous` and pick up where it stopped: a step that
 * already succeeded is not run again.
 */

// ---- What a graph may be ---------------------------------------------------------------------

/** Steps in one graph. */
export const MAX_STEPS = 100;
/** Edges in one graph. */
export const MAX_EDGES = 300;
/** Steps in a workflow all together, loops included. */
export const MAX_NODES = 400;
/** How deep loops may nest. */
export const MAX_DEPTH = 6;
/** A loop's own limit, as the editor offers it. */
export const MAX_LOOP_LIMIT = 50;
/** A step's prompt or script, in characters. */
export const MAX_TEXT = 20_000;
/** A step's title, in characters. */
export const MAX_TITLE = 200;
/** The most steps one run may execute, loops and nesting counted. */
export const MAX_EXECUTIONS = 1000;

const KINDS: StepKind[] = ['agent', 'shell', 'python', 'javascript', 'condition', 'join', 'loop', 'workflow'];
const SCRIPT_KINDS: StepKind[] = ['shell', 'python', 'javascript'];
const OPS = ['set', 'equals', 'contains', 'gt', 'lt'] as const;

/** A graph that isn't runnable, in a message meant to be shown as it is. */
export class GraphError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GraphError';
  }
}

/** A step of a run failed; `key` is its place in the graph (see the log keys). */
export class StepFailure extends Error {
  readonly key: string;
  readonly stepId: string;
  constructor(message: string, key: string, stepId: string) {
    super(message);
    this.name = 'StepFailure';
    this.key = key;
    this.stepId = stepId;
  }
}

/** The run was stopped (its signal aborted), not failed. */
export class RunStopped extends Error {
  readonly stopped = true;
  constructor(message = 'Stopped.') {
    super(message);
    this.name = 'RunStopped';
  }
}

/** Whether a thrown thing means the run was stopped rather than that a step failed. */
export const isStopped = (e: unknown) => !!e && typeof e === 'object' && (e as { stopped?: unknown }).stopped === true;

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const entries = (list: unknown[]) => list.map((value, index) => [index, value] as const);
/** A value as it reads in a message, for data that came in with the wrong shape. */
const show = (value: unknown) =>
  typeof value === 'string'
    ? `"${value.slice(0, 40)}"`
    : value === undefined
      ? 'nothing'
      : Array.isArray(value)
        ? 'a list'
        : isObject(value)
          ? 'an object'
          : String(value);

/** Checks a workflow and everything nested in it. Throws `GraphError` with what is wrong. */
export function validateGraph(w: Workflow): void {
  if (!isObject(w)) throw new GraphError('The workflow is not an object.');
  for (const field of ['id', 'name', 'slug'] as const) {
    if (typeof w[field] !== 'string' || !w[field].trim()) throw new GraphError(`The workflow needs a ${field}.`);
  }
  if (w.projectId !== undefined && typeof w.projectId !== 'string')
    throw new GraphError("The workflow's projectId must be text or left out.");
  if (typeof w.updatedAt !== 'number' || !Number.isFinite(w.updatedAt)) throw new GraphError('The workflow needs an updatedAt time.');
  if (w.questions !== undefined && typeof w.questions !== 'boolean') throw new GraphError('questions must be true or false, or left out.');
  if (!Array.isArray(w.inputs)) throw new GraphError('The workflow needs a list of inputs.');
  const inputs = checkInputs(w.inputs);
  // What comes after the slash command when a workflow declares no inputs, or alongside the named
  // ones, always reaches a step as {{inputs.prompt}} (see lib/workflows/inputs).
  inputs.add('prompt');
  checkFlow(w, 'The workflow', { inputs, steps: new Set<string>(), loop: false }, 1, { left: MAX_NODES });
  const total = executions(w, 1);
  if (total > MAX_EXECUTIONS) {
    throw new GraphError(
      `This workflow could run ${total} steps, over the limit of ${MAX_EXECUTIONS}: narrow a loop's limit or its steps.`,
    );
  }
}

/**
 * The most steps this workflow could ever run, counting every loop's limit and every nesting level:
 * a loop of 50 inside a loop of 50 is 2 500 turns of its steps, not 100. `callee` finds the workflows
 * its steps start, to count theirs too; they must not call each other in a circle.
 */
export function executions(graph: FlowGraph, times: number, callee?: (id: string) => FlowGraph | undefined): number {
  let total = graph.steps.length * times;
  for (const step of graph.steps) {
    if (step.kind === 'loop' && step.loop?.graph) total += executions(step.loop.graph, times * step.loop.limit, callee);
    const called = step.kind === 'workflow' && step.call ? callee?.(step.call.workflow) : undefined;
    if (called) total += executions(called, times, callee);
    if (total > MAX_EXECUTIONS) return total;
  }
  return total;
}

/** Input names, unique and usable in `{{inputs.name}}`. Returns them for the reference checks. */
function checkInputs(list: unknown[]): Set<string> {
  const names = new Set<string>();
  for (const [i, raw] of entries(list)) {
    if (!isObject(raw)) throw new GraphError(`Input ${i + 1} is not an object.`);
    const input = raw as unknown as FlowInput;
    if (typeof input.name !== 'string' || !INPUT_NAME.test(input.name)) {
      throw new GraphError(
        `Input ${i + 1} needs a name of letters, digits, "_" or "-" starting with a letter, not ${show(input.name)}.`,
      );
    }
    if (names.has(input.name)) throw new GraphError(`Two inputs are named "${input.name}".`);
    names.add(input.name);
    if (input.label !== undefined && typeof input.label !== 'string')
      throw new GraphError(`Input "${input.name}" needs its label as text.`);
    if (input.required !== undefined && typeof input.required !== 'boolean')
      throw new GraphError(`Input "${input.name}" needs required as true or false.`);
    if (input.default !== undefined && typeof input.default !== 'string')
      throw new GraphError(`Input "${input.name}" needs its default as text.`);
  }
  return names;
}

/** What a step's references may point at where they are written. */
type Scope = { inputs: Set<string>; steps: Set<string>; loop: boolean };

/** One graph: its steps, its edges, and the graphs its loops hold. */
function checkFlow(graph: FlowGraph, at: string, scope: Scope, depth: number, budget: { left: number }): void {
  if (depth > MAX_DEPTH) throw new GraphError(`Loops nest ${MAX_DEPTH} levels deep at most.`);
  if (!Array.isArray(graph.steps)) throw new GraphError(`${at} needs a list of steps.`);
  if (!Array.isArray(graph.edges)) throw new GraphError(`${at} needs a list of edges.`);
  if (!graph.steps.length) throw new GraphError(`${at} has no steps.`);
  if (graph.steps.length > MAX_STEPS) throw new GraphError(`${at} has more than ${MAX_STEPS} steps.`);
  if (graph.edges.length > MAX_EDGES) throw new GraphError(`${at} has more than ${MAX_EDGES} connections.`);
  budget.left -= graph.steps.length;
  if (budget.left < 0) throw new GraphError(`The workflow has more than ${MAX_NODES} steps in all.`);

  const ids = new Set<string>();
  const steps: FlowStep[] = [];
  for (const [i, raw] of entries(graph.steps)) {
    if (!isObject(raw)) throw new GraphError(`${at} step ${i + 1} is not an object.`);
    const step = raw as unknown as FlowStep;
    if (typeof step.id !== 'string' || !STEP_ID.test(step.id) || step.id === '__proto__') {
      throw new GraphError(`${at} step ${i + 1} needs an id of letters, digits, "_" or "-", not ${show(step.id)}.`);
    }
    if (ids.has(step.id)) throw new GraphError(`${at} has two steps named "${step.id}".`);
    ids.add(step.id);
    steps.push(step);
  }
  checkEdges(graph.edges, ids, steps, at);
  const parents = new Map(steps.map((step) => [step.id, [] as string[]]));
  for (const edge of graph.edges) parents.get(edge.to)!.push(edge.from);
  const roots = steps.filter((step) => !parents.get(step.id)!.length);
  if (roots.length && roots.every((step) => step.detached)) {
    throw new GraphError(`${at} has nothing wired from its start, so it would do nothing.`);
  }
  for (const step of steps) {
    const upstream = new Set<string>();
    const visit = (id: string) => {
      for (const parent of parents.get(id) ?? [])
        if (!upstream.has(parent)) {
          upstream.add(parent);
          visit(parent);
        }
    };
    visit(step.id);
    checkStep(step, `${at} step "${step.id}"`, { ...scope, steps: new Set([...scope.steps, ...upstream]) }, depth, budget);
  }
}

function checkStep(step: FlowStep, at: string, scope: Scope, depth: number, budget: { left: number }): void {
  if (typeof step.title !== 'string' || !step.title.trim()) throw new GraphError(`${at} needs a title.`);
  if (step.title.length > MAX_TITLE) throw new GraphError(`${at}'s title is longer than ${MAX_TITLE} characters.`);
  if (!KINDS.includes(step.kind)) throw new GraphError(`${at} is a ${show(step.kind)}, which isn't one of ${KINDS.join(', ')}.`);
  for (const place of ['x', 'y'] as const) {
    if (step[place] !== undefined && (typeof step[place] !== 'number' || !Number.isFinite(step[place]))) {
      throw new GraphError(`${at} has a ${place} that is not a number.`);
    }
  }
  if (step.model !== undefined && typeof step.model !== 'string') throw new GraphError(`${at} needs its model as text.`);
  if (step.detached !== undefined && typeof step.detached !== 'boolean') throw new GraphError(`${at} needs detached as true or false.`);
  if (step.kind === 'agent' || SCRIPT_KINDS.includes(step.kind)) {
    if (typeof step.text !== 'string' || !step.text.trim()) throw new GraphError(`${at} (${step.kind}) needs text to run.`);
    if (step.text.length > MAX_TEXT) throw new GraphError(`${at} is longer than ${MAX_TEXT} characters.`);
  } else if (step.text !== undefined && typeof step.text !== 'string') {
    throw new GraphError(`${at} has text that is not text.`);
  }
  // Only an agent's text is filled in: a script reads the workflow data itself (see data.ts).
  if (step.kind === 'agent') checkRefs(step.text as string, at, scope);
  if (step.kind === 'condition') checkCondition(step, at, scope);
  if (step.kind === 'loop') checkLoop(step, at, scope, depth, budget);
  if (step.kind === 'workflow') checkCall(step, at, scope);
}

/** That the workflow exists and takes these inputs is checked where the others are known (see library.ts). */
function checkCall(step: FlowStep, at: string, scope: Scope): void {
  const call = step.call;
  if (!isObject(call) || typeof call.workflow !== 'string' || !call.workflow.trim()) throw new GraphError(`${at} needs a workflow to run.`);
  if (call.inputs === undefined) return;
  if (!isObject(call.inputs)) throw new GraphError(`${at} needs its inputs as names with text values.`);
  for (const [name, value] of Object.entries(call.inputs)) {
    if (typeof value !== 'string') throw new GraphError(`${at} needs its input "${name}" as text.`);
    if (value.length > MAX_TEXT) throw new GraphError(`${at}'s input "${name}" is longer than ${MAX_TEXT} characters.`);
    checkRefs(value, at, scope);
  }
}

function checkCondition(step: FlowStep, at: string, scope: Scope): void {
  const condition = step.condition;
  if (!isObject(condition))
    throw new GraphError(`${at} (a condition) needs a left side, an operator and, except for "set", a right side.`);
  if (typeof condition.left !== 'string' || !condition.left.trim()) throw new GraphError(`${at} needs a left side to look at.`);
  if (typeof condition.op !== 'string' || !OPS.includes(condition.op as (typeof OPS)[number])) {
    throw new GraphError(`${at} compares with ${show(condition.op)}: use ${OPS.join(', ')}.`);
  }
  const needsRight = condition.op !== 'set';
  if (needsRight && (typeof condition.right !== 'string' || !condition.right.trim()))
    throw new GraphError(`${at} needs a right side to compare with.`);
  if (!needsRight && condition.right !== undefined && typeof condition.right !== 'string')
    throw new GraphError(`${at} has a right side that is not text.`);
  checkRefs(condition.left, at, scope);
  if (typeof condition.right === 'string') checkRefs(condition.right, at, scope);
}

function checkLoop(step: FlowStep, at: string, scope: Scope, depth: number, budget: { left: number }): void {
  const loop = step.loop;
  if (!isObject(loop)) throw new GraphError(`${at} (a loop) needs a limit and the steps to repeat.`);
  if (typeof loop.limit !== 'number' || !Number.isInteger(loop.limit) || loop.limit < 1 || loop.limit > MAX_LOOP_LIMIT) {
    throw new GraphError(`${at} repeats ${show(loop.limit)} times: a loop runs between 1 and ${MAX_LOOP_LIMIT} times.`);
  }
  if (loop.items !== undefined) {
    if (typeof loop.items !== 'string' || !loop.items.trim()) throw new GraphError(`${at} needs its list as text, or left out.`);
    checkRefs(loop.items, at, scope);
  }
  if (!isObject(loop.graph)) throw new GraphError(`${at} needs the steps to repeat.`);
  checkFlow(loop.graph, `${at}'s loop`, { ...scope, loop: true }, depth + 1, budget);
}

/** Every `{{...}}` in an agent's text, a condition or a loop list points at something that exists. */
function checkRefs(text: string, at: string, scope: Scope): void {
  for (const raw of findRefs(text)) {
    const ref = parseRef(raw);
    if (!ref) {
      throw new GraphError(
        `${at} refers to {{${raw}}}, which isn't inputs.<name>, steps.<id>.output, steps.<id>.exitCode, steps.<id>.json.<field>, loop.item or loop.index.`,
      );
    }
    if (ref.kind === 'input' && !scope.inputs.has(ref.name))
      throw new GraphError(`${at} refers to input "${ref.name}", which the workflow doesn't ask for.`);
    if ((ref.kind === 'output' || ref.kind === 'json' || ref.kind === 'exitCode') && !scope.steps.has(ref.step)) {
      throw new GraphError(`${at} refers to step "${ref.step}", which isn't in its graph.`);
    }
    if (ref.kind === 'loop' && !scope.loop) throw new GraphError(`${at} uses {{${raw}}}, which only means something inside a loop.`);
  }
}

function checkEdges(edges: unknown[], ids: Set<string>, steps: FlowStep[], at: string): void {
  const kindOf = new Map(steps.map((s) => [s.id, s.kind]));
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  const seen = new Set<string>();
  const branches = new Map<string, Set<string>>();
  const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);

  for (const [i, raw] of entries(edges)) {
    if (!isObject(raw)) throw new GraphError(`${at} connection ${i + 1} is not an object.`);
    const edge = raw as unknown as FlowEdge;
    if (typeof edge.from !== 'string' || !ids.has(edge.from))
      throw new GraphError(`${at} connection ${i + 1} starts at ${show(edge.from)}, which isn't a step.`);
    if (typeof edge.to !== 'string' || !ids.has(edge.to))
      throw new GraphError(`${at} connection ${i + 1} ends at ${show(edge.to)}, which isn't a step.`);
    if (edge.from === edge.to) throw new GraphError(`${at} step "${edge.from}" connects to itself.`);
    if (edge.when !== undefined && edge.when !== 'true' && edge.when !== 'false') {
      throw new GraphError(`${at} connection ${edge.from} → ${edge.to} has ${show(edge.when)}: a branch is "true" or "false".`);
    }
    const kind = kindOf.get(edge.from)!;
    if (edge.when !== undefined && kind !== 'condition') {
      throw new GraphError(
        `${at} connection ${edge.from} → ${edge.to} is a "${edge.when}" branch, but ${edge.from} is a ${kind}, not a condition.`,
      );
    }
    if (kind === 'condition' && !edge.when)
      throw new GraphError(`${at} connection ${edge.from} → ${edge.to} needs when "true" or "false": ${edge.from} is a condition.`);
    const same = `${edge.from}\u0000${edge.to}\u0000${edge.when ?? ''}`;
    if (seen.has(same)) throw new GraphError(`${at} connects ${edge.from} to ${edge.to} twice.`);
    seen.add(same);
    if (edge.when) {
      const taken = branches.get(edge.from) ?? new Set<string>();
      if (taken.has(edge.when)) throw new GraphError(`${at} step "${edge.from}" has two "${edge.when}" branches.`);
      taken.add(edge.when);
      branches.set(edge.from, taken);
    }
    bump(incoming, edge.to);
    (outgoing.get(edge.from) ?? outgoing.set(edge.from, []).get(edge.from)!).push(edge.to);
  }

  for (const step of steps) {
    if (step.kind === 'condition' && !outgoing.get(step.id)?.length)
      throw new GraphError(`${at} step "${step.id}" is a condition with no branches.`);
    if (step.kind === 'join' && !incoming.get(step.id))
      throw new GraphError(`${at} step "${step.id}" is a join with nothing before it to wait for.`);
  }

  // Kahn's: what's left over once every step with nothing before it has been taken out is a cycle.
  const left = new Map<string, number>();
  for (const id of ids) left.set(id, incoming.get(id) ?? 0);
  const queue = [...ids].filter((id) => !left.get(id));
  for (let i = 0; i < queue.length; i++) {
    for (const to of outgoing.get(queue[i]) ?? []) {
      const n = (left.get(to) ?? 0) - 1;
      left.set(to, n);
      if (!n) queue.push(to);
    }
  }
  if (queue.length < ids.size) {
    const inCycle = [...ids].filter((id) => (left.get(id) ?? 0) > 0);
    throw new GraphError(`${at} has a cycle through ${inCycle.slice(0, 5).join(', ')}.`);
  }
}

// ---- Running it ------------------------------------------------------------------------------

export interface RunOptions {
  /** Stopping the run: every step gets this signal and the ones beside it are cancelled with it. */
  signal: AbortSignal;
  /** How many steps may run at once across the whole run, loops included. */
  parallel: number;
  /** Every step's start and finish, as it happens, keyed for a later retry. */
  log: (event: StepLog) => void;
  /** Runs one agent, script or workflow step; `key` is its log's. The runner never calls it for a condition, a join or a loop. */
  execute: (step: FlowStep, context: StepContext, signal: AbortSignal, key: string) => Promise<Result>;
  /** The earlier run's logs: a step that finished there is not run again. */
  previous?: StepLog[];
}

type Outcome = 'done' | 'skipped' | 'error' | 'stopped';

type Run = {
  inputs: Values;
  previous: Map<string, StepLog>;
  options: RunOptions;
  /** Aborted when the run is stopped *or* when a step failed, so the peers come down with it. */
  controller: AbortController;
  /** Only the caller's signal sets this: it tells a stopped run from one that failed. */
  cancelled: boolean;
  /** Steps started so far in this run, loops included, against `MAX_EXECUTIONS`. */
  executed: number;
  failure?: { message: string; key: string; stepId: string };
  gate: Gate;
};

/** How many steps of this run may be inside `execute` at once. */
class Gate {
  private busy = 0;
  private queue: { settle: () => void }[] = [];
  constructor(private limit: () => number) {}

  take(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new RunStopped());
    if (this.busy < this.limit() && !this.queue.length) {
      this.busy++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const entry = {
        settle: () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
      };
      const onAbort = () => {
        this.queue = this.queue.filter((q) => q !== entry);
        reject(new RunStopped());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.queue.push(entry);
    });
  }

  give() {
    this.busy = Math.max(0, this.busy - 1);
    while (this.busy < this.limit() && this.queue.length) {
      this.busy++;
      this.queue.shift()!.settle();
    }
  }
}

/** A step whose result says it failed (a non-zero exit code, or an agent that reported FAILED:). */
class StepExit extends Error {
  constructor(
    message: string,
    readonly result: Result,
  ) {
    super(message);
  }
}

/** Runs the workflow to the end. Throws `RunStopped` if stopped, `StepFailure` if a step failed. */
export async function runGraph(w: Workflow, inputs: Values, options: RunOptions): Promise<void> {
  validateGraph(w);
  if (!options || typeof options.execute !== 'function' || typeof options.log !== 'function')
    throw new GraphError('runGraph needs somewhere to run steps and somewhere to log them.');
  if (!isObject(options.signal)) throw new GraphError('runGraph needs a signal to stop with.');

  const previous = new Map<string, StepLog>();
  for (const log of options.previous ?? []) {
    if (isObject(log) && typeof log.key === 'string' && log.status === 'done' && typeof log.output === 'string')
      previous.set(log.key, log);
  }

  const controller = new AbortController();
  const run: Run = {
    inputs: givenInputs(w, inputs),
    previous,
    options,
    controller,
    cancelled: false,
    executed: 0,
    gate: new Gate(() => Math.max(1, Math.floor(options.parallel) || 1)),
  };
  const stop = () => {
    run.cancelled = true;
    controller.abort();
  };
  if (options.signal.aborted) stop();
  else options.signal.addEventListener('abort', stop, { once: true });
  try {
    await flow(run, w, undefined, '');
  } finally {
    options.signal.removeEventListener('abort', stop);
  }
  if (run.cancelled) throw new RunStopped();
  if (run.failure) throw new StepFailure(run.failure.message, run.failure.key, run.failure.stepId);
}

/** Inputs with their defaults, as text; a required one that wasn't given stops the run before it starts. */
function givenInputs(w: Workflow, given: Values): Values {
  const source = isObject(given) ? (given as Record<string, unknown>) : {};
  const out: Values = {};
  for (const input of w.inputs) {
    const raw = source[input.name];
    const value =
      raw === undefined || raw === null
        ? (input.default ?? '')
        : typeof raw === 'string'
          ? raw
          : typeof raw === 'number' || typeof raw === 'boolean'
            ? String(raw)
            : JSON.stringify(raw);
    if (!value.trim() && input.required) throw new GraphError(`Input "${input.name}" needs a value.`);
    out[input.name] = value;
  }
  // Whatever followed the slash command, whether or not the workflow declares an input for it.
  if (out.prompt === undefined) out.prompt = source.prompt === undefined || source.prompt === null ? '' : String(source.prompt);
  return out;
}

/** One graph, nested or not. `prefix` is where its steps' log keys start, so a retry matches. */
async function flow(run: Run, graph: FlowGraph, parent: StepContext | undefined, prefix: string): Promise<void> {
  const context: StepContext = {
    inputs: run.inputs,
    steps: Object.assign(Object.create(null), parent?.steps) as Record<string, Result>,
    ...(parent?.loop ? { loop: parent.loop } : {}),
  };
  const incoming = new Map<string, FlowEdge[]>();
  const kindOf = new Map(graph.steps.map((s) => [s.id, s.kind]));
  for (const edge of graph.edges) {
    const list = incoming.get(edge.to);
    if (list) list.push(edge);
    else incoming.set(edge.to, [edge]);
  }
  const settled = new Map<string, { outcome: Outcome; branch?: boolean }>();
  const started = new Set<string>();
  const running = new Map<string, Promise<void>>();

  /** Everything before it has settled, one way or another. */
  const ready = (step: FlowStep) => (incoming.get(step.id) ?? []).every((edge) => settled.has(edge.from));
  /** A path reached it: something before it finished and, for a condition, took this branch. */
  const reached = (step: FlowStep) => {
    const edges = incoming.get(step.id);
    // A step nothing leads into starts with the graph, unless the editor left it unwired from Start.
    if (!edges?.length) return !step.detached;
    return edges.some((edge) => {
      const from = settled.get(edge.from);
      if (!from || from.outcome !== 'done') return false;
      if (kindOf.get(edge.from) === 'condition') return !!edge.when && from.branch === (edge.when === 'true');
      return !edge.when;
    });
  };

  const settle = (step: FlowStep, outcome: Outcome, at: number, o: { result?: Result; error?: unknown; branch?: boolean } = {}) => {
    if (outcome === 'done' && o.result) context.steps[step.id] = o.result;
    settled.set(step.id, { outcome, ...(o.branch === undefined ? {} : { branch: o.branch }) });
    const event: StepLog = {
      key: prefix + step.id,
      stepId: step.id,
      title: step.title,
      status: outcome,
      startedAt: at,
      endedAt: Date.now(),
    };
    if (outcome === 'done' && o.result) {
      event.output = o.result.output;
      if (o.result.json !== undefined) event.json = o.result.json;
      if (o.result.exitCode !== undefined) event.exitCode = o.result.exitCode;
    } else if (outcome === 'error') {
      const result = o.error instanceof StepExit ? o.error.result : undefined;
      event.output = result?.output ?? messageOf(o.error);
      if (result?.json !== undefined) event.json = result.json;
      if (result?.exitCode !== undefined) event.exitCode = result.exitCode;
    } else if (outcome === 'skipped' || outcome === 'stopped') {
      event.output = '';
    }
    run.options.log(event);
    // The first failure is the run's: everything still going is asked to stop with it.
    if (outcome === 'error' && !run.failure) {
      run.failure = {
        message:
          o.error instanceof StepExit || o.error instanceof StepFailure
            ? messageOf(o.error)
            : `Step "${step.title}" failed: ${messageOf(o.error)}`,
        key: prefix + step.id,
        stepId: step.id,
      };
      run.controller.abort();
    }
  };

  const start = (step: FlowStep) => {
    started.add(step.id);
    const key = prefix + step.id;
    const at = Date.now();
    const task = (async () => {
      // Validation bounds what a graph could run; this is the same bound held while it runs.
      if (++run.executed > MAX_EXECUTIONS) {
        settle(step, 'error', at, {
          error: new GraphError(`A run of this workflow would execute more than ${MAX_EXECUTIONS} steps.`),
        });
        return;
      }
      const reused = run.previous.get(key);
      if (reused) {
        const result = resultOfLog(reused);
        settle(step, 'done', at, { result, ...(step.kind === 'condition' ? { branch: result.output.trim() === 'true' } : {}) });
        return;
      }
      // The runner's own steps: no slot, and they never reach `execute`.
      if (step.kind === 'condition') {
        const branch = evaluate(step, context);
        settle(step, 'done', at, { result: { output: branch ? 'true' : 'false' }, branch });
        return;
      }
      if (step.kind === 'join') {
        settle(step, 'done', at, { result: { output: '' } });
        return;
      }
      if (step.kind === 'loop') {
        run.options.log({ key, stepId: step.id, title: step.title, status: 'running', startedAt: at });
        try {
          settle(step, 'done', at, { result: await loopSteps(run, step, context, key) });
        } catch (e) {
          settle(step, e instanceof StepFailure ? 'error' : run.controller.signal.aborted ? 'stopped' : 'error', at, { error: e });
        }
        return;
      }
      // An agent, a script or another workflow: one slot of the run's parallelism, then the caller's `execute`.
      try {
        await run.gate.take(run.controller.signal);
      } catch {
        settle(step, 'stopped', at);
        return;
      }
      try {
        run.options.log({ key, stepId: step.id, title: step.title, status: 'running', startedAt: at });
        // An agent's text is filled in here; a script gets the data whole and reads it itself.
        const text = step.kind === 'agent' ? renderTemplate(step.text ?? '', context) : (step.text ?? '');
        const call = step.call && {
          ...step.call,
          inputs: Object.fromEntries(Object.entries(step.call.inputs ?? {}).map(([k, v]) => [k, renderTemplate(v, context)])),
        };
        const result = checkResult(await run.options.execute({ ...step, text, ...(call ? { call } : {}) }, context, run.controller.signal, key), step);
        if (result.exitCode !== undefined && result.exitCode !== 0) throw new StepExit(failMessage(step, result), result);
        settle(step, 'done', at, { result });
      } catch (e) {
        const outcome: Outcome = e instanceof StepExit ? 'error' : run.controller.signal.aborted ? 'stopped' : 'error';
        settle(step, outcome, at, { error: e });
      } finally {
        run.gate.give();
      }
    })().finally(() => running.delete(step.id));
    running.set(step.id, task);
  };

  while (true) {
    if (!run.controller.signal.aborted) {
      for (const step of graph.steps) {
        if (started.has(step.id) || !ready(step)) continue;
        // Nothing reached it: every path into it was a branch that wasn't taken, or a step that was
        // skipped itself. It settles without running, so what comes after it isn't left waiting.
        if (reached(step)) start(step);
        else {
          started.add(step.id);
          settle(step, 'skipped', Date.now());
        }
      }
    }
    if (!running.size) {
      // A pass that only skipped steps settles them without ever running anything: a chain of skips
      // is walked one step at a time, so look again unless the run is over or was stopped.
      if (run.controller.signal.aborted || settled.size === graph.steps.length) break;
      continue;
    }
    await Promise.race([...running.values()]);
  }
}

/** The loop's nested graph, once per item or once per turn of its limit, one after another. */
async function loopSteps(run: Run, step: FlowStep, context: StepContext, key: string): Promise<Result> {
  const loop = step.loop!;
  const items = loop.items === undefined ? undefined : itemsOf(loop.items, context);
  const count = Math.min(loop.limit, items ? items.length : loop.limit);
  for (let i = 0; i < count; i++) {
    // A failure outside this loop stops it like any other stop; one inside makes it fail.
    if (run.cancelled || (run.failure && !run.failure.key.startsWith(`${key}/`))) throw new RunStopped();
    if (run.failure) throw new StepFailure(run.failure.message, key, step.id);
    await flow(
      run,
      loop.graph,
      { inputs: run.inputs, steps: context.steps, loop: { item: items ? items[i] : i, index: i } },
      `${key}/${i}/`,
    );
  }
  if (run.cancelled || (run.failure && !run.failure.key.startsWith(`${key}/`))) throw new RunStopped();
  if (run.failure) throw new StepFailure(run.failure.message, key, step.id);
  const past = items && items.length > loop.limit ? ` (${items.length} in the list, stopped at the limit of ${loop.limit})` : '';
  return { output: `${count} iteration${count === 1 ? '' : 's'} of "${step.title}" finished${past}.` };
}

/** The list a loop repeats over: a step's JSON array, a JSON string, or one item per line. */
function itemsOf(expr: string, context: StepContext): unknown[] {
  const value = resolveExpr(expr, context);
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null) return [];
  const text = (typeof value === 'string' ? value : renderValue(value)).trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // Not JSON: lines it is.
  }
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function evaluate(step: FlowStep, context: StepContext): boolean {
  const condition = step.condition!;
  const left = resolveExpr(condition.left, context);
  const here = renderValue(left);
  const there = condition.right === undefined ? '' : renderValue(resolveExpr(condition.right, context));
  switch (condition.op) {
    case 'set':
      return left !== undefined && left !== null && here !== '';
    case 'equals': {
      const a = number(here);
      const b = number(there);
      return here === there || (a !== undefined && b !== undefined && a === b);
    }
    case 'contains':
      return there !== '' && here.toLowerCase().includes(there.toLowerCase());
    default: {
      // Numbers compare as numbers; anything else by how it sorts.
      const a = number(here);
      const b = number(there);
      const order = a !== undefined && b !== undefined ? (a < b ? -1 : a > b ? 1 : 0) : here < there ? -1 : here > there ? 1 : 0;
      return condition.op === 'gt' ? order > 0 : order < 0;
    }
  }
}

const number = (text: string) => {
  const t = text.trim();
  if (!t) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
};

/** What `execute` handed back, made safe to keep and to refer to. */
function checkResult(result: unknown, step: FlowStep): Result {
  if (!isObject(result)) throw new Error(`Step "${step.title}" gave back no result.`);
  const out: Result = {
    output: typeof result.output === 'string' ? result.output : result.output === undefined ? '' : String(result.output),
  };
  if (result.json !== undefined) out.json = result.json;
  if (result.exitCode !== undefined) {
    const code = Number(result.exitCode);
    if (!Number.isFinite(code)) throw new Error(`Step "${step.title}" gave back an exit code that is not a number.`);
    out.exitCode = code;
  }
  return out;
}

const resultOfLog = (log: StepLog): Result => {
  const result: Result = { output: typeof log.output === 'string' ? log.output : '' };
  if (log.json !== undefined) result.json = log.json;
  if (log.exitCode !== undefined) result.exitCode = log.exitCode;
  return result;
};

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

const failMessage = (step: FlowStep, result: Result) => {
  const tail = result.output.trim().slice(0, 400);
  return `Step "${step.title}" failed${result.exitCode === undefined ? '' : ` with exit code ${result.exitCode}`}${tail ? `:\n${tail}` : '.'}`;
};
