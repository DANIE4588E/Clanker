import { normalizeInputs } from '@/lib/workflows/inputs';
import { revision, unapproved } from '@/lib/workflows/library';
import type { FlowInput, LaunchOptions, Values, Workflow } from '@/lib/workflows/types';
import { destinationChat } from './destination';
import { useFlowHistory, useWorkflows } from '@/store/workflows';
import { type Schedule } from '@/store/schedules';

/**
 * What a schedule runs: its own prompt, or a saved workflow (see store/schedules, and ./runner, which
 * launches it). A workflow is a program that runs shell commands and agent steps on its own, so two
 * things are checked here before it runs: that the workflow is on the device that runs it with inputs
 * that still fit it (`targetProblem`), and that someone has read it and trusted it there (`trustNote`,
 * since a run while the user is away is never waited for).
 */

/** What the user has to fix, in few words for a list and in full for the page or a run's error. */
export type TargetProblem = { short: string; detail: string };

/** The workflow a schedule runs, or undefined: it sends its prompt, or its workflow isn't on this device. */
export function workflowOf(s: Pick<Schedule, 'workflowId'>, workflows = useWorkflows.getState().workflows): Workflow | undefined {
  return s.workflowId ? workflows[s.workflowId] : undefined;
}

/** Why it can't run here: the workflow is gone, or its saved inputs no longer fit it. Null when it's ready. */
export function targetProblem(s: Pick<Schedule, 'workflowId' | 'inputs'>, workflows = useWorkflows.getState().workflows): TargetProblem | null {
  if (!s.workflowId) return null;
  const w = workflows[s.workflowId];
  if (!w)
    return {
      short: 'its workflow is gone from this device',
      detail: 'The workflow it runs isn’t on this device: it was deleted, or hasn’t synced yet. Edit the schedule to choose another, or set it back to its own instruction.',
    };
  try {
    normalizeInputs(w, s.inputs ?? {});
  } catch (e) {
    return { short: `its inputs need fixing (${w.name})`, detail: `The workflow “${w.name}” won’t take the inputs saved with it: ${e instanceof Error ? e.message : String(e)}` };
  }
  return null;
}

/** The values to run it with, with the workflow's own defaults filled in. Throws what's missing or wrong. */
export const runInputs = (s: Pick<Schedule, 'inputs'>, w: Workflow): Values => normalizeInputs(w, s.inputs ?? {});

/**
 * What this device still needs before it can run the schedule unattended: a workflow that runs on its
 * own has to be read and trusted first, and trust never carries over from a paired device. Null when
 * it's trusted here, or this device can't tell (its project's folder is elsewhere). Says "this
 * device": only say it when the schedule runs here (see ./where).
 */
export function trustNote(s: Pick<Schedule, 'workflowId' | 'projectId'>, w: Workflow): string | null {
  if (!useFlowHistory.persist.hasHydrated()) return null; // Not read back yet: say nothing rather than warn wrongly.
  let key: string;
  try {
    key = revision(w, s.projectId);
  } catch {
    return null;
  }
  let others: Workflow[];
  try {
    others = unapproved(w, s.projectId);
  } catch (e) {
    return `“${w.name}” can’t run as it is: ${e instanceof Error ? e.message : String(e)}`;
  }
  if (useFlowHistory.getState().trusted[key] && !others.length) return null;
  return `“${w.name}” isn’t reviewed and trusted on this device yet, so it can’t run here while you’re away. Run it once by hand and trust it on the Workflows page.`;
}

/**
 * What to launch one run with. Its own chat, if it has one, says which project the run is in and
 * which model it uses; otherwise the schedule's project and model do. Throws what's wrong with its
 * inputs, or when it has no chat to run in.
 */
export function launchOptions(s: Schedule): LaunchOptions {
  const w = workflowOf(s);
  if (!w) throw new Error(`The workflow it runs (${s.workflowId}) isn’t on this device.`);
  const chat = destinationChat(s);
  const live = chat;
  return {
    workflowId: s.workflowId!,
    inputs: runInputs(s, w),
    scheduleId: s.id,
    // The user isn't watching: it must already be trusted, rather than wait for a review.
    unattended: true,
    model: { endpointId: s.endpointId, model: s.model },
    ...(live ? { chatId: live.id } : s.projectId ? { projectId: s.projectId } : {}),
  };
}

/** The workflow's inputs the form has fields for: its own, plus the `prompt` every run carries. */
export const inputFields = (w: Workflow): FlowInput[] =>
  w.inputs.some((f) => f.name === 'prompt') ? w.inputs : [{ name: 'prompt', label: 'Instruction' }, ...w.inputs];

/** Its inputs for a list: filled with the workflow's defaults when they fit, as saved when they don't. */
export function inputRows(s: Pick<Schedule, 'inputs'>, w: Workflow): [string, string][] {
  try {
    return Object.entries(runInputs(s, w));
  } catch {
    return Object.entries(s.inputs ?? {});
  }
}

/** The values it will run with, in words: `workflow "Morning digest" (/digest) with branch=dev`. */
export function describeTarget(s: Pick<Schedule, 'workflowId' | 'inputs'>, workflows = useWorkflows.getState().workflows): string {
  const w = workflowOf(s, workflows);
  if (!w) return `workflow ${s.workflowId} (not on this device)`;
  let values: Values;
  try {
    values = runInputs(s, w);
  } catch (e) {
    return `workflow “${w.name}” (${e instanceof Error ? e.message : String(e)})`;
  }
  const parts = Object.entries(values)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}=${v.length > 60 ? `${v.slice(0, 60).trimEnd()}…` : v}`);
  return `workflow “${w.name}” (/${w.slug})${parts.length ? ` with ${parts.join(', ')}` : ''}`;
}
