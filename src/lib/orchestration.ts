import type { ToolSpec } from './providers';

export type Role = 'planner' | 'executor';
export const HANDOFF = 'orchestrator_handoff';
const handoff: ToolSpec = {
  name: HANDOFF,
  description:
    'Transfer this same conversation to the other role. Call alone. Planner: send the execution plan. Executor: report completion or a blocker for planner review.',
  parameters: {
    type: 'object',
    properties: {
      summary: {
        type: 'string',
        description: 'Concrete steps, checks and escalation conditions, or progress, evidence and blockers. No private reasoning.',
      },
    },
    required: ['summary'],
  },
};

// Deny by default: a newly installed plugin, MCP wrapper or script must not be a way around planning.
const inspection = new Set([
  'read_file',
  'skill_view',
  'list_files',
  'search_files',
  'web_search',
  'web_fetch',
  'ask_user',
  'exit_plan_mode',
  'context_status',
  'search_context',
  'retrieve_output',
  'memory_search',
  'search_chats',
  'read_chat',
  'schedule_list',
  'board_view',
  'workflow_list',
  'workflow_inspect',
  'workflow_status',
  'workflow_read',
  'weather_forecast',
  'job_output',
]);
export function roleTools(tools: ToolSpec[], role: Role) {
  const allowed = role === 'planner' ? tools.filter((t) => inspection.has(t.name)) : tools;
  return [...allowed, handoff];
}

export const rolePrompt = {
  planner: `You are the planner in a single shared conversation. Inspect and clarify using read-only tools. Answer questions and reviews directly when no changes are needed. For work requiring action, call orchestrator_handoff alone with a concrete plan, checks and conditions for replanning. Keep settled follow-ups brief. The executor has the normal enabled action tools, not your read-only subset. In /plan use exit_plan_mode first and wait for approval. The executor's long inputs and outputs are shortened for you: read a file or use retrieve_output only where a decision depends on it, and leave details, debugging and code to the executor. At a progress checkpoint, if the work is on track, hand off again right away in a sentence or two; otherwise, and after repeated failures, send only what changes, as the plan still stands. On return, review actual evidence against the user's request. If incomplete, hand off corrected steps; otherwise give the final answer yourself. Delegate any pending goal_done, todo updates and file presentation to the executor before finishing.`,
  executor: `You are the executor in the same conversation. Carry out the planner's latest instructions within user permissions. Verify results. Call orchestrator_handoff alone with evidence when finished, or immediately for an unexpected interface, repeated failure, unresolved decision or other blocker. Do not write a final answer to the user: the planner reviews and answers. Report results, not private reasoning.`,
};

// Rounds of the executor between progress reviews. Each review costs a turn of the stronger model over
// the whole history, so they're a safety net: finished work, blockers and repeated failures come
// back to the planner on their own.
export const CHECKPOINT = 30;
const PROGRESS = 'Progress checkpoint';
const FAILING = 'Repeated verification failure';
// Transfers in a row with nothing carried out in between, which is two roles passing the task back
// and forth. Long work is not a loop, however many reviews it takes: the rounds-per-reply setting
// bounds that, as it does without an orchestrator.
const MAX_IDLE_TRANSFERS = 16;
const LIMIT = `Handoff limit reached: ${MAX_IDLE_TRANSFERS} handoffs in a row with no work carried out in between.`;
// Keeping notes is not carrying out work.
const bookkeeping = new Set(['todo_write', 'compress', 'decompress']);
const verification = new Set(['run_shell', 'run_python', 'run_javascript', 'job_output']);

/** Per reply; transfers only take effect between complete model/tool batches. */
export class Orchestration {
  role: Role = 'planner';
  reason = 'Planning';
  private transfers = 0;
  private rounds = 0;
  private failures = 0;
  private plan = '';
  /** What the planner changed at the latest checkpoint or repeated failure; the plan it goes with stays. */
  private update = '';
  private report = '';

  get exhausted() {
    return this.transfers >= MAX_IDLE_TRANSFERS;
  }

  request() {
    return [
      `[Orchestrator: ${this.role} · ${this.reason}]`,
      this.plan && `Current plan: ${this.plan}`,
      this.update && `Latest instructions, which override the plan where they differ: ${this.update}`,
      this.report && `Executor report (verify against tool results): ${this.report}`,
      this.exhausted && `${LIMIT} Give an honest final answer including unfinished work.`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  handoff(summary: unknown, planning: boolean, alone: boolean) {
    if (!alone || typeof summary !== 'string' || !summary.trim())
      return { isError: true, output: 'Call orchestrator_handoff alone with a nonempty summary.' };
    if (planning) return { isError: true, output: 'Plan mode requires user approval via exit_plan_mode before execution.' };
    if (this.exhausted) return { isError: true, output: `${LIMIT} Summarize the result.` };
    if (this.role === 'planner') {
      const text = summary.trim().slice(0, 8000);
      const revised = !!this.plan;
      if (revised && (this.reason === PROGRESS || this.reason === FAILING)) this.update = text;
      else {
        this.plan = text;
        this.update = '';
      }
      this.reason = revised ? 'Revised plan' : 'Executing plan';
      this.report = '';
      this.role = 'executor';
      this.transfers++;
    } else this.review('Reviewing report', summary);
    return { output: `Control transferred to ${this.role}.` };
  }

  review(reason: string, report = '') {
    if (this.role === 'executor') this.transfers++;
    this.role = 'planner';
    this.reason = reason;
    this.rounds = this.failures = 0;
    this.report = report.trim().slice(0, 6000);
  }

  afterBatch(results: { name: string; failed: boolean }[]) {
    if (this.role !== 'executor') return;
    if (results.some((r) => !r.failed && !inspection.has(r.name) && !bookkeeping.has(r.name))) this.transfers = 0;
    for (const result of results) {
      if (!verification.has(result.name)) continue;
      this.failures = result.failed ? this.failures + 1 : 0;
      if (this.failures >= 2) return this.review(FAILING);
    }
    if (++this.rounds >= CHECKPOINT) this.review(PROGRESS);
  }
}
