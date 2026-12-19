import {
  agentName,
  buildFixDraft,
  clipText,
  emptyTokens,
  finalSummaryFromTasks,
  newTask,
  parsePlan,
  parseVerdict,
  pickReadyTask,
  skipUnreachable,
  type SwarmMessageKind,
  type SwarmPlan,
  type SwarmRun,
  type SwarmTask,
  type SwarmAgent,
  type SwarmVerdict,
} from './core';

/**
 * The swarm's scheduler and lifecycle, independent of models, React and storage.
 *
 * A run is: the lead plans once -> workers run ready tasks in parallel on a scope-aware DAG ->
 * the lead verifies the real result -> optional single fix round -> final answer. Each dependency's
 * report reaches only the tasks that need it, and the board carries deltas, which keeps every
 * worker's context small. The model and store are ports, so the orchestration can be tested with
 * fakes and cancelled through one AbortSignal.
 */

export type TokenCounts = { calls: number; input: number; output: number; cached: number };

export type SwarmTaskOutcome = {
  ok: boolean;
  summary: string;
  files?: string[];
  outOfScope?: string[];
  error?: string;
  blockedReason?: string;
  tokens?: TokenCounts;
};

export type SwarmModelPort = {
  /** Raw planner reply; the orchestrator parses and validates it. */
  plan(run: SwarmRun, signal: AbortSignal): Promise<{ raw: string; tokens?: TokenCounts }>;
  work(run: SwarmRun, task: SwarmTask, agent: SwarmAgent, attempt: number, signal: AbortSignal): Promise<SwarmTaskOutcome>;
  verify(run: SwarmRun, round: number, signal: AbortSignal): Promise<{ raw: string; tokens?: TokenCounts }>;
};

export type SwarmStorePort = {
  load(runId: string): SwarmRun | undefined;
  /** Applies `fn` to the latest stored run and returns the new run (the store publishes it). */
  commit(runId: string, fn: (draft: SwarmRun) => void): SwarmRun;
};

const MAX_MESSAGES = 240;

function addMessage(draft: SwarmRun, from: string, kind: SwarmMessageKind, text: string, taskId?: string) {
  draft.seq += 1;
  draft.messages.push({
    id: `m${draft.seq}`,
    seq: draft.seq,
    at: Date.now(),
    from,
    fromName: agentName(draft, from),
    kind,
    ...(taskId ? { taskId } : {}),
    text: clipText(text, 560),
  });
  if (draft.messages.length > MAX_MESSAGES) draft.messages = draft.messages.slice(-MAX_MESSAGES);
}

function addTokens(agent: TokenCounts, tokens: TokenCounts | undefined) {
  if (!tokens) return;
  agent.calls += tokens.calls;
  agent.input += tokens.input;
  agent.output += tokens.output;
  agent.cached += tokens.cached;
}

function recordLeadReply(draft: SwarmRun, tokens: TokenCounts | undefined) {
  const lead = draft.agents.find((a) => a.kind === 'lead');
  if (lead) {
    lead.status = 'idle';
    addTokens(lead, tokens);
  }
  addTokens(draft.stats, tokens);
}

const userStopped = (signal: AbortSignal) => signal.aborted;

function markStopped(port: SwarmStorePort, runId: string, summary = 'Swarm stopped by user.'): SwarmRun {
  return port.commit(runId, (draft) => {
    draft.status = 'stopped';
    draft.phase = 'Stopped';
    draft.summary = summary;
    draft.finishedAt = Date.now();
    for (const t of Object.values(draft.tasks)) {
      if (t.status === 'todo' || t.status === 'running' || t.status === 'blocked') {
        t.status = 'skipped';
        if (!t.error) t.error = 'Stopped by user.';
      }
    }
    for (const a of draft.agents) {
      if (a.status !== 'done') {
        a.status = 'stopped';
        a.taskId = undefined;
        a.finishedAt ??= Date.now();
      }
    }
    addMessage(draft, 'system', 'system', summary);
  });
}

function markError(port: SwarmStorePort, runId: string, error: string): SwarmRun {
  return port.commit(runId, (draft) => {
    draft.status = 'error';
    draft.phase = 'Failed';
    draft.error = clipText(error, 500);
    draft.summary = `**Swarm could not finish:** ${clipText(error, 400)}`;
    draft.finishedAt = Date.now();
    for (const t of Object.values(draft.tasks)) {
      if (t.status === 'running' || t.status === 'todo' || t.status === 'blocked') {
        t.status = 'skipped';
        if (!t.error) t.error = clipText(error, 300);
      }
    }
    for (const a of draft.agents) {
      if (a.status !== 'done' && a.status !== 'stopped') a.status = 'error';
      a.taskId = undefined;
    }
    addMessage(draft, 'system', 'system', `Swarm failed: ${error}`);
  });
}

function finalize(port: SwarmStorePort, runId: string, summary: string, verificationNote?: string): SwarmRun {
  return port.commit(runId, (draft) => {
    draft.status = 'done';
    draft.phase = 'Done';
    draft.finishedAt = Date.now();
    draft.summary = clipText(summary, 4000) || finalSummaryFromTasks(draft);
    if (verificationNote) draft.verificationNote = clipText(verificationNote, 1200);
    for (const t of Object.values(draft.tasks)) {
      if (t.status === 'running' || t.status === 'todo' || t.status === 'blocked') {
        t.status = 'skipped';
        if (!t.error) t.error = 'Not finished.';
      }
    }
    for (const a of draft.agents) {
      a.status = 'done';
      a.taskId = undefined;
      a.finishedAt ??= Date.now();
    }
  });
}

function settleOutcome(
  port: SwarmStorePort,
  runId: string,
  taskId: string,
  agentId: string,
  outcome: SwarmTaskOutcome,
  signal: AbortSignal
) {
  port.commit(runId, (draft) => {
    const task = draft.tasks[taskId];
    const agent = draft.agents.find((a) => a.id === agentId);
    if (!task || !agent) return;
    agent.status = 'idle';
    agent.taskId = undefined;
    agent.finishedAt = Date.now();
    addTokens(agent, outcome.tokens);
    addTokens(draft.stats, outcome.tokens);
    addTokens(task.tokens, outcome.tokens);
    task.finishedAt = Date.now();

    if (userStopped(signal)) {
      task.status = 'skipped';
      task.error = 'Stopped by user.';
      return;
    }
    const outOfScope = (outcome.outOfScope ?? []).filter(Boolean);
    if (outcome.ok && !outcome.blockedReason) {
      task.status = 'done';
      task.result = clipText(outcome.summary || 'Done.', 1400);
      task.files = [...new Set([...(outcome.files ?? []), ...outOfScope])].slice(0, 24);
      if (outOfScope.length) task.outOfScope = outOfScope.slice(0, 12);
      task.error = undefined;
      addMessage(draft, agent.id, 'done', `${task.id} ${task.title}: ${clipText(task.result, 420)}`, task.id);
      if (outOfScope.length) {
        addMessage(draft, 'system', 'note', `${agent.name} (${task.id}) changed files outside its write scope: ${outOfScope.join(', ')}`, task.id);
      }
    } else {
      const reason = outcome.blockedReason
        ? `Blocked: ${clipText(outcome.blockedReason, 400)}`
        : clipText(outcome.error || 'The worker did not finish.', 400);
      if (task.attempts < 2) {
        task.status = 'todo';
        task.owner = undefined;
        task.startedAt = undefined;
        task.error = reason;
        addMessage(draft, agent.id, 'blocker', `${task.id} ${task.title} hit a problem; trying once more. ${reason}`, task.id);
      } else {
        task.status = 'failed';
        task.error = reason;
        addMessage(draft, agent.id, 'blocker', `${task.id} ${task.title} failed after ${task.attempts} attempts. ${reason}`, task.id);
      }
    }
    if (draft.status === 'fixing') draft.phase = 'Fixing issues from verification';
    else if (draft.status === 'running') draft.phase = 'Workers are on it';
  });
}

/** Runs every task that can run now, respecting dependencies, seats and write scopes. */
async function runWave(runId: string, port: SwarmStorePort, models: SwarmModelPort, signal: AbortSignal) {
  const inflight = new Map<string, Promise<void>>();
  for (;;) {
    if (userStopped(signal)) break;
    const run = port.load(runId);
    if (!run) return;

    // Launch as many ready tasks as there are idle workers and non-conflicting scopes.
    for (;;) {
      const current = port.load(runId);
      if (!current || userStopped(signal)) break;
      const activeScopes = current.order
        .map((id) => current.tasks[id])
        .filter((t): t is SwarmTask => !!t && t.status === 'running')
        .map((t) => t.scope);
      const free = current.agents.find((a) => a.kind === 'worker' && a.status === 'idle' && !a.taskId);
      const next = pickReadyTask(current, activeScopes);
      if (!free || !next) break;

      const updated = port.commit(runId, (draft) => {
        const task = draft.tasks[next.id];
        const agent = draft.agents.find((a) => a.id === free.id);
        if (!task || !agent || task.status !== 'todo' || agent.status !== 'idle') return;
        task.status = 'running';
        task.attempts += 1;
        task.owner = agent.id;
        task.startedAt = Date.now();
        task.error = undefined;
        task.blockedReason = undefined;
        agent.status = 'working';
        agent.taskId = task.id;
        agent.startedAt = Date.now();
        draft.phase = `${agent.name} is on ${task.id}: ${task.title}`;
        if (task.attempts > 1) addMessage(draft, 'system', 'note', `${task.id} retry ${task.attempts - 1} goes to ${agent.name}.`, task.id);
      });
      const task = updated.tasks[next.id];
      const agent = updated.agents.find((a) => a.id === free.id);
      if (!task || !agent || task.status !== 'running' || task.owner !== agent.id) continue;

      const p = (async () => {
        let outcome: SwarmTaskOutcome;
        try {
          outcome = await models.work(updated, task, agent, task.attempts, signal);
        } catch (e) {
          outcome = { ok: false, summary: '', error: e instanceof Error ? e.message : String(e), tokens: emptyTokens() };
        }
        settleOutcome(port, runId, task.id, agent.id, outcome, signal);
      })().finally(() => {
        inflight.delete(task.id);
      });
      inflight.set(task.id, p);
    }

    if (inflight.size) {
      await Promise.race(inflight.values());
      continue;
    }

    // Nothing is running and no task was ready. Anything still pending is waiting on work that
    // failed or was skipped; close it out. If something became ready anyway, loop and run it.
    let skipped = 0;
    const after = port.commit(runId, (draft) => {
      const ids = skipUnreachable(draft);
      skipped = ids.length;
      if (ids.length) addMessage(draft, 'system', 'note', `Skipped (a prerequisite did not finish): ${ids.join(', ')}.`);
    });
    if (skipped) continue;
    const stillReady = after.order.some((id) => {
      const t = after.tasks[id];
      return !!t && t.status === 'todo' && t.dependsOn.every((d) => after.tasks[d]?.status === 'done');
    });
    if (!stillReady) break;
  }
  await Promise.allSettled([...inflight.values()]);
}

/** Runs one swarm to completion; cancelling `signal` stops it cleanly and keeps what was done. */
export async function orchestrateSwarm(
  runId: string,
  port: SwarmStorePort,
  models: SwarmModelPort,
  signal: AbortSignal
): Promise<SwarmRun> {
  const initial = port.load(runId);
  if (!initial) throw new Error(`No swarm run ${runId}.`);

  // ---- 1. The lead plans once ----
  if (initial.status === 'planning') {
    let reply: { raw: string; tokens?: TokenCounts };
    try {
      port.commit(runId, (draft) => {
        draft.status = 'planning';
        draft.phase = `${agentName(draft, 'lead')} is planning`;
        draft.startedAt ??= Date.now();
        const lead = draft.agents.find((a) => a.kind === 'lead');
        if (lead) {
          lead.status = 'planning';
          lead.startedAt = Date.now();
        }
      });
      reply = await models.plan(initial, signal);
    } catch (e) {
      if (userStopped(signal)) return markStopped(port, runId);
      return markError(port, runId, e instanceof Error ? e.message : String(e));
    }
    if (userStopped(signal)) return markStopped(port, runId);
    let plan: SwarmPlan;
    try {
      plan = parsePlan(reply.raw, initial.options.teamSize);
    } catch (e) {
      port.commit(runId, (draft) => recordLeadReply(draft, reply.tokens));
      return markError(port, runId, e instanceof Error ? e.message : String(e));
    }
    port.commit(runId, (draft) => {
      recordLeadReply(draft, reply.tokens);
      draft.status = 'running';
      draft.phase = 'Workers are on it';
      draft.planSummary = plan.summary;
      draft.tasks = {};
      draft.order = [];
      for (const td of plan.tasks) {
        draft.tasks[td.id] = newTask(td);
        draft.order.push(td.id);
      }
      addMessage(draft, 'lead', 'plan', `${plan.summary}${plan.verification ? ` Verification: ${plan.verification}` : ''}`);
    });
  }

  let round = 0;
  for (;;) {
    if (userStopped(signal)) return markStopped(port, runId);

    // ---- 2. Workers execute the DAG ----
    await runWave(runId, port, models, signal);
    if (userStopped(signal)) return markStopped(port, runId);

    const run = port.load(runId);
    if (!run) throw new Error(`Swarm run ${runId} disappeared.`);
    const anyDone = run.order.some((id) => run.tasks[id]?.status === 'done');

    // ---- 3. The lead verifies (and at most one fix round follows) ----
    if (run.options.verify && anyDone) {
      let reply: { raw: string; tokens?: TokenCounts };
      try {
        port.commit(runId, (draft) => {
          draft.status = 'verifying';
          draft.phase = `${agentName(draft, 'lead')} is ${round === 0 ? 'verifying' : 're-checking'}`;
          const lead = draft.agents.find((a) => a.kind === 'lead');
          if (lead) lead.status = 'verifying';
        });
        reply = await models.verify(run, round, signal);
      } catch (e) {
        if (userStopped(signal)) return markStopped(port, runId);
        return markError(port, runId, e instanceof Error ? e.message : String(e));
      }
      if (userStopped(signal)) return markStopped(port, runId);
      const verdict: SwarmVerdict = parseVerdict(reply.raw);
      let addedFix = 0;
      let unresolved = '';
      port.commit(runId, (draft) => {
        recordLeadReply(draft, reply.tokens);
        addMessage(draft, 'lead', 'verdict', verdict.pass ? `Verification passed. ${verdict.summary}` : `Verification found ${verdict.issues.length} issue(s). ${verdict.summary}`);
        if (verdict.pass || !verdict.issues.length || draft.fixes >= 1) {
          // Done: either it passed, only notes came back, or the one fix round already ran.
          if (!verdict.pass && verdict.issues.length) {
            unresolved = verdict.issues.map((i) => `${i.taskId ? `${i.taskId}: ` : ''}${i.problem}`).join('; ');
          }
          return;
        }
        const issues = verdict.issues.slice(0, 4);
        for (let i = 0; i < issues.length; i++) {
          const issue = issues[i];
          const original = issue.taskId ? draft.tasks[issue.taskId] : undefined;
          const id = `f${i + 1}`;
          if (draft.tasks[id]) continue;
          const fix = buildFixDraft(issue, original, id);
          // An issue that names no task may touch whatever the team already owns, not nothing.
          if (!original) fix.scope = [...new Set(draft.order.flatMap((tid) => draft.tasks[tid]?.scope ?? []))].slice(0, 24);
          draft.tasks[id] = newTask(fix, { fixOf: original?.id, attempts: 0 });
          draft.order.push(id);
          addedFix++;
        }
        if (addedFix) {
          draft.fixes += 1;
          draft.status = 'fixing';
          draft.phase = 'Fixing issues from verification';
          addMessage(draft, 'lead', 'note', `Fix round: ${issues.map((i) => i.problem).join('; ')}`);
        }
      });
      if (addedFix > 0) {
        round++;
        continue;
      }
      return finalize(port, runId, verdict.summary, unresolved ? `Unresolved after fix round: ${unresolved}` : undefined);
    }

    // Verification off (or nothing completed): answer from the task reports.
    return finalize(port, runId, finalSummaryFromTasks(run));
  }
}

