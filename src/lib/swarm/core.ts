import { globToRegex } from '../tools/globMatch';

/**
 * /megaswarm's domain model and planning/coordination logic. Everything here is pure: the
 * orchestrator, the store and the UI all build on these types and helpers, and the tests run
 * them directly. Token discipline lives here too: tight plan schemas, compact worker briefs,
 * board deltas instead of whole transcripts, and dependency results passed only where needed.
 */

export type SwarmTaskStatus = 'todo' | 'running' | 'blocked' | 'done' | 'failed' | 'skipped';
export type SwarmRunStatus = 'planning' | 'running' | 'verifying' | 'fixing' | 'done' | 'stopped' | 'error';
export type SwarmAgentStatus = 'idle' | 'planning' | 'working' | 'verifying' | 'done' | 'error' | 'stopped';
export type SwarmMessageKind = 'plan' | 'note' | 'finding' | 'blocker' | 'done' | 'system' | 'verdict';

/**
 * The three roles a swarm is made of. Each gets its own model and reasoning level, so a fast cheap
 * model can do the work while a stronger one plans it and checks the result.
 */
export type SwarmRole = 'planner' | 'worker' | 'verifier';

export const SWARM_ROLES: SwarmRole[] = ['planner', 'worker', 'verifier'];

/** The model and reasoning level one role runs on. A null effort keeps the model's own setting. */
export type SwarmRoleModel = { endpointId: string; model: string; effort: string | null };

export type SwarmRoles = Record<SwarmRole, SwarmRoleModel>;

export type SwarmOptions = {
  /** Total named agents, including the lead; between TEAM_MIN and TEAM_MAX. */
  teamSize: number;
  /** The model and effort per role. The planner runs alone until the plan exists, then the team appears. */
  roles?: SwarmRoles;
  /** Run the lead's verification pass and one fix round when it finds concrete issues. */
  verify: boolean;
};

export const TEAM_MIN = 2;
export const TEAM_MAX = 20;
export const DEFAULT_TEAM_SIZE = 5;

export const DEFAULT_SWARM_LEAD = 'Atlas';
const ROSTER = [
  { name: DEFAULT_SWARM_LEAD, role: 'Lead', color: '#6E8BFF' },
  { name: 'Nova', role: 'Scout', color: '#F59E0B' },
  { name: 'Kai', role: 'Builder', color: '#10B981' },
  { name: 'Lyra', role: 'Analyst', color: '#8B5CF6' },
  { name: 'Orin', role: 'Builder', color: '#EC4899' },
  { name: 'Suki', role: 'Tester', color: '#06B6D4' },
  { name: 'Vega', role: 'Scribe', color: '#EF4444' },
  { name: 'Milo', role: 'Builder', color: '#0D9488' },
  { name: 'Iris', role: 'Researcher', color: '#A855F7' },
  { name: 'Theo', role: 'Builder', color: '#EA580C' },
  { name: 'Uma', role: 'Reviewer', color: '#0284C7' },
  { name: 'Rex', role: 'Builder', color: '#65A30D' },
  { name: 'Cleo', role: 'Tester', color: '#C026D3' },
  { name: 'Finn', role: 'Builder', color: '#2563EB' },
  { name: 'Zara', role: 'Researcher', color: '#CA8A04' },
  { name: 'Otis', role: 'Builder', color: '#4F46E5' },
  { name: 'Nell', role: 'Analyst', color: '#16A34A' },
  { name: 'Hugo', role: 'Builder', color: '#E11D48' },
  { name: 'Pia', role: 'Tester', color: '#0891B2' },
  { name: 'Bram', role: 'Scribe', color: '#7C3AED' },
] as const;

/** Any integer from TEAM_MIN to TEAM_MAX; fractions round and bad values fall back to the default. */
export const clampTeamSize = (n: number) => {
  if (!Number.isFinite(n)) return DEFAULT_TEAM_SIZE;
  return Math.min(TEAM_MAX, Math.max(TEAM_MIN, Math.round(n)));
};
export const maxTasksFor = (teamSize: number) => Math.min(24, Math.max(4, clampTeamSize(teamSize) * 2));

export type SwarmAgent = {
  id: string;
  name: string;
  /** Short role label, e.g. Lead, Scout, Builder. */
  role: string;
  kind: 'lead' | 'worker';
  color: string;
  status: SwarmAgentStatus;
  taskId?: string;
  model: string;
  calls: number;
  input: number;
  output: number;
  cached: number;
  startedAt?: number;
  finishedAt?: number;
};

export type SwarmTask = {
  id: string;
  title: string;
  brief: string;
  role: string;
  deliverable: string;
  acceptance: string;
  /** Workspace-relative paths or globs this task may write; empty for read-only tasks. */
  scope: string[];
  dependsOn: string[];
  status: SwarmTaskStatus;
  owner?: string;
  attempts: number;
  result?: string;
  files?: string[];
  error?: string;
  blockedReason?: string;
  /** Files this task changed outside its declared scope, found by the runtime's snapshot. */
  outOfScope?: string[];
  tokens: { calls: number; input: number; output: number; cached: number };
  startedAt?: number;
  finishedAt?: number;
  fixOf?: string;
};

export type SwarmMessage = {
  id: string;
  /** Board sequence number, 1-based and never reused; swarm_board read uses it as its cursor. */
  seq: number;
  at: number;
  from: string;
  fromName: string;
  kind: SwarmMessageKind;
  taskId?: string;
  text: string;
};

export type SwarmStats = { calls: number; input: number; output: number; cached: number };

export type SwarmRun = {
  id: string;
  conversationId: string;
  /** The assistant message that will carry the final answer, once written. */
  messageId?: string;
  goal: string;
  status: SwarmRunStatus;
  phase: string;
  options: SwarmOptions;
  /** Per-role models and reasoning levels. Runs saved before this feature carry none; `roleModelFor` falls back to the fields below. */
  roles?: SwarmRoles;
  endpointId: string;
  model: string;
  /** @deprecated The planner's endpoint and model, kept so runs saved before roles exist still play back. */
  workerEndpointId?: string;
  /** @deprecated The workers' model. See `roles`. */
  workerModel?: string;
  /** @deprecated One effort for every role. See `roles`. */
  effort?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  error?: string;
  summary?: string;
  /** The lead's one-line description of the plan. */
  planSummary?: string;
  verificationNote?: string;
  agents: SwarmAgent[];
  tasks: Record<string, SwarmTask>;
  order: string[];
  messages: SwarmMessage[];
  seq: number;
  stats: SwarmStats;
  fixes: number;
};

export type SwarmTaskDraft = {
  id: string;
  title: string;
  brief: string;
  role: string;
  deliverable: string;
  acceptance: string;
  scope: string[];
  dependsOn: string[];
};

export type SwarmPlan = {
  summary: string;
  tasks: SwarmTaskDraft[];
  verification: string;
};

export type SwarmVerdict = {
  pass: boolean;
  issues: { taskId: string; problem: string; instructions: string }[];
  summary: string;
};

export const ZERO_STATS = (): SwarmStats => ({ calls: 0, input: 0, output: 0, cached: 0 });

export const emptyTokens = () => ({ calls: 0, input: 0, output: 0, cached: 0 });

/** Display names appear in system prompts and board lines, never in routing IDs. */
export function swarmLeadNameError(name: string): string | null {
  if (typeof name !== 'string' || !name.trim()) return 'Enter a lead name.';
  const label = name.trim().normalize('NFKC');
  if (label.length > 24) return 'Use at most 24 characters.';
  if (/[\p{C}\p{Zl}\p{Zp}]/u.test(name) || !/^\p{L}[\p{L}\p{M}\p{N} '\u2019-]*$/u.test(label)) {
    return 'Start with a letter and use only letters, numbers, spaces, apostrophes or hyphens.';
  }
  const key = label.toLowerCase();
  if (ROSTER.some((seat, i) => i > 0 && seat.name.toLowerCase() === key)) return 'A worker already uses that name.';
  if (key === 'swarm' || key === 'system') return 'That name is reserved for board messages.';
  return null;
}

function swarmLeadName(name: string): string {
  return swarmLeadNameError(name) ? DEFAULT_SWARM_LEAD : name.trim().normalize('NFKC');
}

export function rosterFor(teamSize: number, leadModel: string, workerModel: string, leadName: string = DEFAULT_SWARM_LEAD): SwarmAgent[] {
  const size = clampTeamSize(teamSize);
  return ROSTER.slice(0, size).map((r, i) => ({
    id: i === 0 ? 'lead' : `w${i}`,
    name: i === 0 ? swarmLeadName(leadName) : r.name,
    role: r.role,
    kind: i === 0 ? 'lead' : 'worker',
    color: r.color,
    status: 'idle',
    model: i === 0 ? leadModel : workerModel,
    calls: 0,
    input: 0,
    output: 0,
    cached: 0,
  }));
}

/** The team for a run's roles: the planner's model leads, every worker runs on the worker role. */
export function rosterForRoles(teamSize: number, roles: SwarmRoles, leadName: string = DEFAULT_SWARM_LEAD): SwarmAgent[] {
  return rosterFor(teamSize, roles.planner.model, roles.worker.model, leadName);
}

/**
 * The model a role runs on. Runs saved before roles existed carry only the chat's model and, for
 * workers, the subagent model, so those still play back on the board.
 */
export function roleModelFor(run: SwarmRun, role: SwarmRole): SwarmRoleModel {
  const picked = run.roles?.[role];
  if (picked?.model) return picked;
  if (role === 'worker') {
    return {
      endpointId: run.workerEndpointId ?? run.endpointId,
      model: run.workerModel ?? run.model,
      effort: run.effort ?? null,
    };
  }
  return { endpointId: run.endpointId, model: run.model, effort: run.effort ?? null };
}

/**
 * The setup form's starting picks: the model each role should follow (the chat's own model unless a
 * default says otherwise) and the reasoning level saved for that role.
 */
export function defaultRoles(
  chat: { endpointId: string; model: string },
  follow: Partial<Record<SwarmRole, { endpointId: string; model: string } | null>> = {},
  efforts: Partial<Record<SwarmRole, string | null>> = {},
): SwarmRoles {
  const one = (role: SwarmRole): SwarmRoleModel => {
    const base = follow[role] ?? chat;
    return { endpointId: base.endpointId, model: base.model, effort: efforts[role] ?? null };
  };
  return { planner: one('planner'), worker: one('worker'), verifier: one('verifier') };
}

export function newTask(draft: SwarmTaskDraft, extra: Partial<SwarmTask> = {}): SwarmTask {
  return {
    id: draft.id,
    title: draft.title,
    brief: draft.brief,
    role: draft.role,
    deliverable: draft.deliverable,
    acceptance: draft.acceptance,
    scope: draft.scope,
    dependsOn: draft.dependsOn,
    status: 'todo',
    attempts: 0,
    tokens: emptyTokens(),
    ...extra,
  };
}

export const clipText = (text: string, max: number) => {
  const t = text.trim();
  return t.length <= max ? t : `${t.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
};

const textOf = (v: unknown, max: number) => clipText(typeof v === 'string' ? v : v == null ? '' : String(v), max);

/** The first JSON object in a model reply, tolerating fences and prose around it. */
export function extractJsonObject(raw: string): unknown | null {
  const text = raw.replace(/```(?:json)?/gi, '').trim();
  const start = text.indexOf('{');
  if (start < 0) return null;
  // Scan for the matching close brace, respecting strings and escapes.
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

const stringList = (v: unknown, maxItems: number, maxLen: number): string[] => {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const s = textOf(item, maxLen).trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
};

/** Drops dependencies that point nowhere, at the task itself, or that would close a cycle. */
function cleanDependencies(tasks: SwarmTaskDraft[]) {
  const ids = new Set(tasks.map((t) => t.id));
  const map = new Map(tasks.map((t) => [t.id, t]));
  for (const t of tasks) t.dependsOn = [...new Set(t.dependsOn)].filter((d) => d !== t.id && ids.has(d));
  // An edge t -> d closes a cycle when d already depends (transitively) on t. Removing those
  // edges in turn leaves every acyclic dependency intact and always terminates.
  const reaches = (from: string, target: string): boolean => {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length) {
      const cur = stack.pop()!;
      if (cur === target) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const next of map.get(cur)?.dependsOn ?? []) stack.push(next);
    }
    return false;
  };
  for (const t of tasks) t.dependsOn = t.dependsOn.filter((d) => !reaches(d, t.id));
}

/** Turns the planner's reply into a bounded, valid DAG of tasks. */
export function parsePlan(raw: string, teamSize: number): SwarmPlan {
  const obj = extractJsonObject(raw);
  if (!obj || typeof obj !== 'object') throw new Error('The planner did not return a JSON plan.');
  const o = obj as Record<string, unknown>;
  const list = Array.isArray(o.tasks) ? o.tasks : Array.isArray(o.subtasks) ? o.subtasks : null;
  if (!list?.length) throw new Error('The planner returned no tasks.');
  const limit = maxTasksFor(teamSize);
  const idMap = new Map<string, string>();
  const picked = list.slice(0, limit).map((item, i) => {
    const it = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const original = textOf(it.id, 30) || `t${i + 1}`;
    const id = `t${i + 1}`;
    if (!idMap.has(original)) idMap.set(original, id);
    return { it, id, original };
  });
  const tasks: SwarmTaskDraft[] = picked.map(({ it, id }) => {
    const title = textOf(it.title ?? it.name ?? it.brief ?? it.description, 90);
    const brief = textOf(it.brief ?? it.description ?? it.task ?? it.instructions ?? title, 900);
    const depsRaw = it.dependsOn ?? it.depends_on ?? it.depends ?? [];
    const deps = stringList(depsRaw, 8, 30)
      .map((d) => idMap.get(d) ?? (/^t\d+$/.test(d) ? d : ''))
      .filter(Boolean);
    return {
      id,
      title: title || `Task ${id.slice(1)}`,
      brief: brief || title,
      role: textOf(it.role, 40) || 'Worker',
      deliverable: textOf(it.deliverable ?? it.output ?? it.result, 220) || title,
      acceptance: textOf(it.acceptance ?? it.done ?? it.doneWhen, 260) || 'The deliverable is complete and checked.',
      scope: stringList(it.scope ?? it.files ?? it.writeScope, 8, 160),
      dependsOn: deps,
    };
  });
  cleanDependencies(tasks);
  return {
    summary: textOf(o.summary, 300) || 'Plan ready.',
    tasks,
    verification: textOf(o.verification, 500),
  };
}

/** Parses the lead's verification reply; text without JSON becomes a summary-only verdict. */
export function parseVerdict(raw: string): SwarmVerdict {
  const obj = extractJsonObject(raw);
  const o = (obj && typeof obj === 'object' ? obj : null) as Record<string, unknown> | null;
  if (!o) return { pass: false, issues: [], summary: clipText(raw, 4000) || 'Verification finished without a report.' };
  const rawIssues = Array.isArray(o.issues) ? o.issues : [];
  const issues = rawIssues.slice(0, 4).flatMap((item) => {
    if (typeof item === 'string' && item.trim()) return [{ taskId: '', problem: clipText(item, 240), instructions: clipText(item, 300) }];
    if (!item || typeof item !== 'object') return [];
    const it = item as Record<string, unknown>;
    const problem = textOf(it.problem ?? it.issue ?? it.description, 240);
    if (!problem) return [];
    return [{ taskId: textOf(it.taskId ?? it.task ?? it.id, 30), problem, instructions: textOf(it.instructions ?? it.fix ?? it.suggestion, 320) || problem }];
  });
  return {
    pass: o.pass === true || o.pass === 'true',
    issues,
    summary: textOf(o.summary ?? o.report ?? o.answer, 4000) || (issues.length ? 'Verification found issues to fix.' : 'Verification passed.'),
  };
}

// ---- Scopes and scheduling -----------------------------------------------------------------------

const normScope = (s: string) => s.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '').replace(/\/+$/, '');
const GLOB = /[*?[\]{}]/;

/** The fixed folder part of a scope, before its first wildcard. */
function staticPrefix(scope: string): string {
  const s = normScope(scope);
  const at = s.search(GLOB);
  const raw = at < 0 ? s : s.slice(0, at);
  return raw.replace(/\/+$/, '');
}

const within = (prefix: string, path: string) => prefix === path || path.startsWith(`${prefix}/`) || path === '' || prefix === '';

/** Whether two write scopes (lists of paths or globs) could touch the same file. Conservative. */
export function scopesOverlap(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return false;
  for (const sa of a) {
    for (const sb of b) {
      const pa = staticPrefix(sa);
      const pb = staticPrefix(sb);
      // A wildcard at the root ("**") covers everything.
      if (!pa || !pb || within(pa, pb) || within(pb, pa)) return true;
    }
  }
  return false;
}

/** Whether `path` is inside at least one write scope. Empty scopes allow no writes. */
export function pathInScope(path: string, scope: string[]): boolean {
  const p = normScope(path);
  if (!p) return false;
  for (const s of scope) {
    const n = normScope(s);
    if (!n) continue;
    if (p === n || p.startsWith(`${n}/`)) return true;
    try {
      if (globToRegex(n).test(p)) return true;
    } catch {
      // A malformed glob is treated as plain text, already checked above.
    }
  }
  return false;
}

/** Tool calls that write workspace files and the paths they name, for the scope guard. */
export function writePathsOf(name: string, input: Record<string, unknown>): string[] | null {
  if (name === 'write_file' || name === 'edit_file' || name === 'delete_path') {
    return typeof input.path === 'string' ? [input.path] : [];
  }
  if (name === 'move_path') {
    return [input.from, input.to].filter((p): p is string => typeof p === 'string');
  }
  return null;
}

/** How many tasks (transitively) wait on this one; scheduling the biggest unblockers first cuts wall time. */
export function descendants(tasks: Record<string, SwarmTask>, id: string): number {
  const children = new Map<string, string[]>();
  for (const t of Object.values(tasks)) {
    for (const d of t.dependsOn) children.set(d, [...(children.get(d) ?? []), t.id]);
  }
  const seen = new Set<string>();
  const stack = [...(children.get(id) ?? [])];
  while (stack.length) {
    const cur = stack.pop()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    stack.push(...(children.get(cur) ?? []));
  }
  return seen.size;
}

/**
 * The next task to start: pending, all prerequisites done, and not overlapping work already in
 * flight. Ties go to the task that unblocks the most others, then plan order.
 */
export function pickReadyTask(run: SwarmRun, activeScopes: string[][]): SwarmTask | null {
  const idx = new Map(run.order.map((id, i) => [id, i]));
  const ready = run.order
    .map((id) => run.tasks[id])
    .filter((t): t is SwarmTask => !!t && t.status === 'todo' && t.dependsOn.every((d) => run.tasks[d]?.status === 'done'))
    .filter((t) => !activeScopes.some((s) => scopesOverlap(t.scope, s)));
  ready.sort((a, b) => descendants(run.tasks, b.id) - descendants(run.tasks, a.id) || (idx.get(a.id) ?? 0) - (idx.get(b.id) ?? 0));
  return ready[0] ?? null;
}

/** Marks pending tasks whose prerequisites can no longer finish as skipped; returns their ids. */
export function skipUnreachable(run: SwarmRun): string[] {
  const skipped: string[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of run.order) {
      const t = run.tasks[id];
      if (!t || t.status !== 'todo') continue;
      if (t.dependsOn.some((d) => !run.tasks[d] || ['failed', 'skipped', 'blocked'].includes(run.tasks[d].status))) {
        t.status = 'skipped';
        t.error = 'A task it depends on did not finish.';
        skipped.push(id);
        changed = true;
      }
    }
  }
  return skipped;
}

// ---- Board and prompts ---------------------------------------------------------------------------

/** Compact board view for swarm_board read: tasks, plus only the messages after `since`. */
export function boardDelta(run: SwarmRun, since: number, viewerId?: string): { text: string; cursor: number } {
  const cursor = run.seq;
  const lines = [`Swarm board — ${run.goal}`, `Status: ${run.status} (${run.phase})`];
  const taskLines = run.order.map((id) => {
    const t = run.tasks[id];
    const owner = t.owner ? ` @${agentName(run, t.owner)}` : '';
    const scope = t.scope.length ? ` [write: ${t.scope.join(', ')}]` : ' [read-only]';
    return `- ${t.id} ${t.status}${owner}: ${t.title}${scope}`;
  });
  if (taskLines.length) lines.push('Tasks:', ...taskLines);
  const fresh = run.messages.filter((m) => m.seq > since).slice(-14);
  if (fresh.length) {
    lines.push('New messages:');
    for (const m of fresh) {
      const mine = viewerId && m.from === viewerId ? ' (you)' : '';
      lines.push(`#${m.seq} ${m.fromName}${mine}${m.taskId ? `/${m.taskId}` : ''} [${m.kind}]: ${m.text}`);
    }
  } else {
    lines.push(`No new messages since #${since}.`);
  }
  lines.push(`(cursor: ${cursor})`);
  return { text: clipText(lines.join('\n'), 6000), cursor };
}

export function agentName(run: SwarmRun, id: string) {
  return run.agents.find((a) => a.id === id)?.name ?? (id === 'system' ? 'Swarm' : id);
}

export function buildPlannerSystem(run: SwarmRun): string {
  const max = maxTasksFor(run.options.teamSize);
  return [
    `You are ${agentName(run, 'lead')}, the lead of a small team of named agents working in one shared workspace.`,
    'Split the goal into a dependency-aware plan that workers can execute in parallel with minimal coordination and token waste.',
    'Return ONLY one JSON object, with no markdown or prose, in this exact shape:',
    '{"summary":"one sentence","tasks":[{"id":"t1","title":"short imperative","role":"Builder","brief":"self-contained instructions","deliverable":"concrete output","acceptance":"how to tell it is done","scope":["src/file.ts or glob"],"dependsOn":[]}],"verification":"checks that prove the goal is done"}',
    `Rules: 1-${max} tasks (prefer few; use only as many as the goal needs). Each task is run by a fresh worker who sees only the goal, this plan and its task brief, so put what it needs in brief: files, exact changes, constraints. Keep briefs compact (<= 420 characters) and titles <= 60 characters.`,
    'scope lists the workspace-relative files or globs the task may write; use [] for read-only tasks. Never give two parallel tasks the same writable path; add dependsOn if one needs the other\'s output. dependsOn may only name task ids in the plan.',
    'After the workers finish, you will verify their work against the goal, so make deliverables and acceptance checkable.',
  ].join('\n');
}

export function buildPlannerPrompt(run: SwarmRun, chatDigest: string, workspaceList: string): string {
  const workers = run.agents.filter((a) => a.kind === 'worker').length;
  const parts = [
    `Goal: ${run.goal}`,
    chatDigest.trim() ? `Recent chat context (may be partial):\n${clipText(chatDigest, 3000)}` : '',
    workspaceList.trim() ? `Workspace, top level:\n${clipText(workspaceList, 1200)}` : '',
    `Team: ${agentName(run, 'lead')} (lead and verifier) + ${workers} workers.`,
    'Respond with the JSON plan only.',
  ];
  return parts.filter(Boolean).join('\n\n');
}

export function buildWorkerSystem(run: SwarmRun): string {
  return [
    `You are a worker on the swarm led by ${agentName(run, 'lead')}. You own exactly one task and share the workspace with other workers.`,
    'Stay strictly inside your task\'s write scope. Read files before editing them. Prefer direct action over discussion.',
    'Use swarm_board to read newer board notes and to post a short finding or blocker (<= 400 characters); do not post status chatter. If blocked, post why and end with a concise report.',
    'Do not start subagents, ask the user, or work on other tasks. You may read anything you need.',
    'End with a concise report: what you did, files changed, checks run, and anything unresolved (<= 180 words).',
  ].join('\n');
}

export function buildWorkerPrompt(run: SwarmRun, task: SwarmTask, attempt: number): string {
  const parts = [
    `Swarm goal: ${run.goal}`,
    `Your task ${task.id}: ${task.title}\nRole: ${task.role}\nBrief: ${task.brief}\nDeliverable: ${task.deliverable}\nAcceptance: ${task.acceptance}`,
    task.scope.length
      ? `Write scope (only modify files matching these paths/globs): ${task.scope.join(', ')}`
      : 'Write scope: read-only. Do not modify or create workspace files for this task; report what you find.',
  ];
  const deps = task.dependsOn.map((id) => run.tasks[id]).filter((t): t is SwarmTask => !!t && t.status === 'done');
  if (deps.length) {
    parts.push(
      'Completed prerequisites (their reports):\n' +
        deps.map((d) => `- ${d.id} ${d.title}: ${clipText(d.result ?? 'Done.', 500)}`).join('\n')
    );
  }
  const notes = run.messages.filter((m) => m.kind !== 'plan' && m.taskId !== task.id).slice(-5);
  if (notes.length) {
    parts.push('Recent team board notes:\n' + notes.map((m) => `- ${m.fromName}${m.taskId ? `/${m.taskId}` : ''} [${m.kind}]: ${clipText(m.text, 300)}`).join('\n'));
  }
  if (attempt > 1 && task.error) {
    parts.push(`This is attempt ${attempt}. Last time it failed: ${clipText(task.error, 400)}. Fix that and finish the task.`);
  }
  parts.push('Start now. Work only on this task and finish with your report.');
  return parts.join('\n\n');
}

export function buildVerifierSystem(run: SwarmRun): string {
  return [
    `You are ${agentName(run, 'lead')}, verifying work done by your swarm. Check the actual workspace and results, not just what workers claim.`,
    'Use read-only inspection and tests/shell commands as needed. Do not edit files; if something needs changing, report it as an issue for a fix worker.',
    'Return ONLY one JSON object, with no markdown or prose:',
    '{"pass":true,"issues":[],"summary":"Markdown final answer for the user"}',
    'issues is a list of concrete defects or unmet acceptance criteria, each {"taskId":"t1","problem":"...","instructions":"..."}; keep empty when pass is true. Only raise issues a worker can fix; note anything else as a caveat in summary.',
    'summary is the user-facing final answer: what was done, key files, checks run, and caveats. Keep it concise (<= 900 characters).',
  ].join('\n');
}

export function buildVerifierPrompt(run: SwarmRun, round: number): string {
  const lines: string[] = [`Swarm goal: ${run.goal}`, `Plan: ${run.planSummary ?? ''}`];
  const checks = run.messages.find((m) => m.kind === 'plan');
  if (checks) lines.push(`Planned verification: ${checks.text}`);
  lines.push('Workers and their results:');
  for (const id of run.order) {
    const t = run.tasks[id];
    const owner = t.owner ? `, ${agentName(run, t.owner)}` : '';
    lines.push(
      `- ${t.id} "${t.title}" — ${t.status}${owner}; scope: ${t.scope.length ? t.scope.join(', ') : 'read-only'}\n  Deliverable: ${t.deliverable}\n  Result: ${clipText(t.result ?? t.error ?? 'No report.', 500)}` +
        (t.files?.length ? `\n  Files: ${t.files.slice(0, 12).join(', ')}` : '') +
        (t.outOfScope?.length ? `\n  WARNING out-of-scope changes: ${t.outOfScope.join(', ')}` : '')
    );
  }
  if (round > 0) lines.push(`This is verification round ${round + 1} after a fix round. Check every earlier issue is actually resolved, and that the fixes did not break anything.`);
  lines.push('Verify in the workspace now and return the JSON verdict only.');
  return lines.join('\n\n');
}

export function buildFixDraft(issue: { taskId: string; problem: string; instructions: string }, original: SwarmTask | undefined, id: string): SwarmTaskDraft {
  const scope = original?.scope ?? [];
  return {
    id,
    title: clipText(`Fix: ${issue.problem}`, 90),
    role: original?.role ?? 'Fixer',
    brief: clipText(
      `Verification found a problem with ${original ? `${original.id} "${original.title}"` : 'the work'}: ${issue.problem}\n` +
        `What to do: ${issue.instructions}\n` +
        (original ? `Original task brief: ${original.brief}` : ''),
      900
    ),
    deliverable: original?.deliverable ?? 'The reported problem is fixed and checked.',
    acceptance: clipText(`The specific problem is resolved: ${issue.problem}`, 260),
    scope,
    dependsOn: [],
  };
}

/** Markdown answer used when verification is off or only findings were returned. */
export function finalSummaryFromTasks(run: SwarmRun): string {
  const done = run.order.filter((id) => run.tasks[id]?.status === 'done');
  const other = run.order.filter((id) => run.tasks[id] && !done.includes(id));
  const lines = [`**Swarm finished: ${clipText(run.goal, 160)}**`, ''];
  for (const id of done) {
    const t = run.tasks[id];
    lines.push(`- **${t.title}** (${agentName(run, t.owner ?? '') || 'worker'}) — ${clipText((t.result ?? 'Done.').replace(/\s+/g, ' '), 260)}`);
  }
  for (const id of other) {
    const t = run.tasks[id];
    lines.push(`- **${t.title}** — ${t.status}: ${clipText((t.error ?? t.result ?? '').replace(/\s+/g, ' '), 160)}`);
  }
  if (run.verificationNote) lines.push('', run.verificationNote);
  return lines.join('\n');
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1000).toFixed(0)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}
