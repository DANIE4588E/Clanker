import { uid } from '@/lib/storage';
import { executeTool, toolOn, type ToolOutcome } from '@/lib/tools';
import { runWorkflowAgent } from '@/lib/subagents';
import { desktopConfig } from '@/platform/desktop';
import {
  extractJson,
  javascriptData,
  posixData,
  powershellData,
  pythonData,
  readToolReport,
  type ToolReport,
  workflowData,
} from './data';
import type { FlowStep, Result, StepAgent, StepContext } from './types';

/**
 * What a workflow step actually does.
 *
 * An agent step is a real subagent (see lib/subagents): a fresh context with the brief, its own tool
 * loop, the chat's workspace, and the same settings and limits — only run so it can be waited for,
 * with no agent above it to ask and nothing left in the chat's report box. It can ask the user only
 * where the workflow allows it (`questions`). A script step goes through
 * the app's own run_shell / run_python / run_javascript tools, so a workflow gets exactly the tool
 * permissions of a chat: a tool that is off, or refused in plan mode, is off or refused here too,
 * and stopping the run kills the command or the worker as it kills a tool call.
 *
 * The step's data is put in front of a script whole (`workflow`, `$workflow`, `$WORKFLOW_JSON` — see
 * data.ts); an agent's text has already had its `{{...}}` filled in by the runner. What the step
 * produced comes back as a `Result`: its text, its JSON when the output holds one, and an exit code,
 * which the runner turns into a failed step when it isn't 0.
 */

/** How long a step's script may run, in seconds (the tools allow up to 1800). */
export const STEP_TIMEOUT_S = 600;

/**
 * What a step's agent is told beyond its own text: there is nobody to ask, and the report is the
 * step's whole output — `FAILED:` at the start of it is how an agent says the task didn't come off.
 */
export const AGENT_RULES = [
  'This is one step of an automated workflow: there is no agent above you to ask, and your report is the only thing this step hands on.',
  'Decide the small and obvious things the brief leaves open yourself and say in your report what you chose. But if it leaves open something that matters and is hard to undo — what to commit, push, release, publish, delete or overwrite, which branch or version, anything reaching past this workspace — and the brief does not say, do not guess: stop short of it and start your report with "FAILED:" and the one question you would ask.',
  'If the step could not be done at all, start your report with "FAILED:" and the reason in a sentence or two.',
].join(' ');

/** The same for a workflow whose agents may ask the user. */
export const ASKING_RULES = [
  'This is one step of a workflow: your report is the only thing this step hands on.',
  'The user may not be watching, and the run waits while you ask. Decide the small and obvious things the brief leaves open yourself and say in your report what you chose. But if it leaves open something that matters and is hard to undo (what to commit, push, release, publish, delete or overwrite, which branch or version, anything reaching past this workspace), ask with ask_user before doing it.',
  'If they skip the question, do not take that as permission: stop short of it and start your report with "FAILED:" and what you needed to know.',
  'If the step could not be done at all, start your report with "FAILED:" and the reason in a sentence or two.',
].join(' ');

export type StepOptions = {
  /** Set when the step's agent may ask the user: the workflow's name, for the notification. */
  asks?: string;
  /** The step's agent as it works, for showing. */
  onAgent?: (agent: StepAgent) => void;
};

/** A report that starts this way says the step did not do its task. */
const REPORT_FAILED = /^\s*(?:[*_]{1,3})?\s*FAILED\s*:/i;

/** Runs one step for the runner. A condition, a join and a loop are the runner's own and never reach here. */
export async function executeStep(
  chatId: string,
  runId: string,
  step: FlowStep,
  context: StepContext,
  signal: AbortSignal,
  options: StepOptions = {},
): Promise<Result> {
  switch (step.kind) {
    case 'agent':
      return agentStep(chatId, runId, step, signal, options);
    case 'shell':
      return shellStep(chatId, runId, step, context, signal);
    case 'python':
      return pythonStep(chatId, runId, step, context, signal);
    case 'javascript':
      return javascriptStep(chatId, runId, step, context, signal);
    default:
      return { output: '', exitCode: 0 };
  }
}

/** A step's agent: the subagent runtime, awaited, with the workflow brief as its prompt. */
async function agentStep(chatId: string, runId: string, step: FlowStep, signal: AbortSignal, options: StepOptions): Promise<Result> {
  // Turned off in Settings, ask_user is off here too.
  const asks = options.asks !== undefined && toolOn('ask_user', chatId) ? options.asks : undefined;
  const prompt = `${step.text ?? ''}\n\n${asks === undefined ? AGENT_RULES : ASKING_RULES}`;
  const run = await runWorkflowAgent({
    conversationId: chatId,
    runId,
    stepId: step.id,
    title: step.title,
    prompt,
    ...(typeof step.model === 'string' && step.model.trim() ? { model: step.model } : {}),
    ...(asks === undefined ? {} : { asks }),
    ...(options.onAgent ? { onRun: (key, agent) => options.onAgent!({ key, prompt, run: agent }) } : {}),
    signal,
  });
  const report = (run.output ?? '').trim();
  if (run.status === 'stopped') throw new Error(report || 'Stopped.');
  const failed = !report || REPORT_FAILED.test(report) || run.status === 'error';
  const result: Result = { output: report || '(the step’s agent wrote no report)', exitCode: failed ? 1 : 0 };
  const json = extractJson(result.output);
  if (json !== undefined) result.json = json;
  return result;
}

/** A shell step: PowerShell on Windows, the phone's or another POSIX shell elsewhere. */
async function shellStep(chatId: string, runId: string, step: FlowStep, context: StepContext, signal: AbortSignal): Promise<Result> {
  const data = workflowData(context);
  const script = step.text ?? '';
  const command = isPowerShell() ? `${powershellData(data)}\r\n${script}` : `${posixData(data)}\n${script}`;
  return toolStep(chatId, runId, step, 'run_shell', { command, timeout_seconds: STEP_TIMEOUT_S }, signal);
}

/** A Python step: the same Pyodide run the chat's run_python uses, with `workflow` in front of it. */
async function pythonStep(chatId: string, runId: string, step: FlowStep, context: StepContext, signal: AbortSignal): Promise<Result> {
  const code = `${pythonData(workflowData(context))}\n${step.text ?? ''}`;
  return toolStep(chatId, runId, step, 'run_python', { code, timeout_seconds: STEP_TIMEOUT_S }, signal);
}

/** A JavaScript step: the same worker run the chat's run_javascript uses, with `workflow` in front of it. */
async function javascriptStep(
  chatId: string,
  runId: string,
  step: FlowStep,
  context: StepContext,
  signal: AbortSignal,
): Promise<Result> {
  const code = `${javascriptData(workflowData(context))}\n${step.text ?? ''}`;
  return toolStep(chatId, runId, step, 'run_javascript', { code, timeout_seconds: STEP_TIMEOUT_S }, signal);
}

/**
 * Runs one of the chat's own tools for a step, as the chat would: same enablement, same workspace,
 * same refusals, same abort. `messageId` is the run's, so files the step touched are told with it.
 */
async function toolStep(
  chatId: string,
  runId: string,
  step: FlowStep,
  name: string,
  input: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Result> {
  const outcome: ToolOutcome = await executeTool(
    { id: `${runId}_${step.id}_${uid()}`, name, input },
    {
      signal,
      conversationId: chatId,
      messageId: runId,
      step: runId,
      // Only context_status reads this, and a workflow step never calls it.
      budget: 0,
      // A step has no call in the chat to be allowed on.
      unattended: true,
    },
  );
  const report = readToolReport(typeof outcome.output === 'string' ? outcome.output : '', name === 'run_shell' ? 'shell' : 'script');
  // The step's output is what the command printed: the tool's own footer and notes come off, so a
  // later step referring to it gets the value and not `[exit code: 0]`. A refusal (a tool that is
  // off, plan mode, a killed command) fails the step whatever the step's own text says.
  const failed = !!outcome.isError || report.timedOut || !!report.error || !!report.exitCode;
  const result: Result = {
    output: failed ? failureNote(report) : report.stdout || report.value || '',
    exitCode: failed ? report.exitCode || 1 : (report.exitCode ?? 0),
  };
  const json = extractJson(`${report.stdout}${report.value ? `\n=> ${report.value}` : ''}`);
  if (json !== undefined) result.json = json;
  return result;
}

/** What a step that didn't come off keeps: what it printed, and why the tool says it failed. */
function failureNote(report: ToolReport): string {
  return [
    report.stdout,
    report.stderr && `[stderr]\n${report.stderr}`,
    report.error && `[error]\n${report.error}`,
    report.timedOut && '[timed out; the process was killed]',
    report.exitCode !== undefined && report.exitCode !== 0 && `[exit code: ${report.exitCode}]`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** Whether a shell step's commands go to PowerShell (the desktop app on Windows) or to a POSIX shell. */
export function isPowerShell(): boolean {
  const desktop = desktopConfig();
  if (!desktop) return false;
  const shell = typeof desktop.shell === 'string' ? desktop.shell : '';
  if (/powershell|pwsh/i.test(shell)) return true;
  // No shell named, on Windows: the host runs PowerShell there.
  return !shell && /^win/i.test(desktop.os ?? '');
}
