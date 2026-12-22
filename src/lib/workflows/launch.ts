import { runOf } from '../devices/runs';
import { engineSync } from '@/platform/link';
import { desktopConfig } from '@/platform/desktop';
import { useChats } from '@/store/chats';
import { selfDeviceId } from '@/store/devices';
import { useSettings } from '@/store/settings';
import { copyAgents, pruneAgents, recordAgent, recordRun, useFlowHistory, useWorkflows } from '@/store/workflows';
import { notifyWorkflow } from '../notifications';
import { uid } from '../storage';
import { currentView } from '../view';
import { validateGraph, runGraph } from './graph';
import { extractJson } from './data';
import { normalizeInputs } from './inputs';
import { revision, target, unapproved } from './library';
import type { FlowRun, FlowStep, LaunchOptions, Result, StepLog } from './types';

const active = new Map<string, AbortController>();
const get = (id: string) => useFlowHistory.getState().runs[id];
const card = (r: FlowRun) => [
  {
    type: 'text' as const,
    text: `${r.workflow.name} · ${r.trustOnly ? 'Trusted without running' : r.status === 'review' ? 'Review required' : r.status} · ${r.device}`,
  },
];
function publish(r: FlowRun) {
  recordRun(r);
  if (!r.messageId) return;
  const chats = useChats.getState();
  if (!r.linked) chats.updateMessage(r.chatId, r.messageId, { content: card(r) });
  else {
    const message = chats.conversations[r.chatId]?.messages.find((m) => m.id === r.messageId);
    if (message) chats.updateMessage(r.chatId, r.messageId, { workflowLinks: { ...message.workflowLinks, [r.id]: card(r)[0].text } });
  }
}
function assertWorkspace(r: FlowRun) {
  const chat = useChats.getState().conversations[r.chatId];
  if (!chat || runOf(chat) || chat.remote || chat.projectId !== r.projectId || target(r.projectId) !== r.workspace)
    throw Error('Workflow workspace changed or unavailable.');
  if (chat.mode === 'plan') throw Error('Exit plan mode before running a workflow.');
  if (chat.endpointId !== r.endpointId || chat.model !== r.model) throw Error('Chat model changed. Start a new run.');
}

/** What a workflow step hands on: the results of the steps its run ended with. */
function resultOf(r: FlowRun): Result {
  const { steps, edges } = r.workflow;
  const last = r.logs.filter((l) => l.status === 'done' && !!l.output && steps.some((s) => s.id === l.key) && !edges.some((e) => e.from === l.key));
  const output = last.map((l) => l.output).join('\n\n');
  const json = last.length === 1 && last[0].json !== undefined ? last[0].json : extractJson(output);
  return { output, ...(json === undefined ? {} : { json }) };
}

/** Runs a workflow step: another workflow as a run of its own, in the same chat, stopped with this one. */
async function runNested(parent: FlowRun, step: FlowStep, key: string, signal: AbortSignal, before: string | undefined, onStart: (id: string) => void) {
  const { workflow: workflowId, inputs = {} } = step.call!;
  const current = useWorkflows.getState().workflows[workflowId];
  if (!current) throw Error('The workflow it runs is no longer on this device.');
  // Retried: it carries on from where its own run stopped, unless it has changed or is asked for something else.
  const old = before ? get(before) : undefined;
  const resume =
    old &&
    ['error', 'stopped', 'interrupted'].includes(old.status) &&
    old.revision === revision(current, parent.projectId) &&
    JSON.stringify(old.inputs) === JSON.stringify(normalizeInputs(current, inputs));
  const { runId, done } = launchWorkflow(
    { workflowId, inputs, chatId: parent.chatId, unattended: parent.unattended, model: { endpointId: parent.endpointId, model: parent.model } },
    resume ? old : undefined,
    undefined,
    undefined,
    { parent: { runId: parent.id, key }, signal },
  );
  onStart(runId);
  await done;
  const run = get(runId);
  if (run?.status !== 'done') throw Error(run?.status === 'error' ? `${current.name}: ${run.error}` : `${current.name} was stopped.`);
  return resultOf(run);
}

async function start(r: FlowRun, previous?: StepLog[], signal?: AbortSignal): Promise<string | undefined> {
  const ctrl = new AbortController();
  const stop = () => ctrl.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop, { once: true });
  // The runs its workflow steps started, by log key.
  const children = new Map(previous?.flatMap((l) => (l.child ? [[l.key, l.child] as const] : [])));
  active.set(r.id, ctrl);
  let run: FlowRun = { ...r, status: 'running', startedAt: Date.now() };
  publish(run);
  try {
    const { executeStep } = await import('./execute');
    await runGraph(run.workflow, run.inputs, {
      previous,
      signal: ctrl.signal,
      parallel: Math.max(1, useSettings.getState().subagentParallelism),
      execute: (step, data, signal, key) => {
        assertWorkspace(run);
        if (step.kind === 'workflow') {
          const before = children.get(key);
          return runNested(run, step, key, signal, before, (child) => {
            children.set(key, child);
            run = { ...run, logs: run.logs.map((l) => (l.key === key ? { ...l, child } : l)) };
            recordRun(run);
          });
        }
        if (step.kind === 'agent') {
          const settings = useSettings.getState();
          if (settings.subagentParallelism < 1 || settings.disabledTools.includes('spawn_agent'))
            throw Error('Enable subagents in Settings to run agent steps.');
        }
        return executeStep(run.chatId, run.id, step, data, signal, {
          ...(run.questions ? { asks: run.workflow.name } : {}),
          onAgent: (agent) => recordAgent(run.id, key, agent),
        });
      },
      log: (event) => {
        const logs = run.logs.slice();
        const index = logs.findIndex((l) => l.key === event.key);
        const child = event.status === 'running' ? undefined : children.get(event.key);
        logs[index === -1 ? logs.length : index] = { ...event, ...(child ? { child } : {}) };
        run = { ...run, logs };
        recordRun(run);
      },
    });
    run = { ...run, status: 'done' };
  } catch (e) {
    run = { ...run, status: 'error', error: e instanceof Error ? e.message : String(e) };
  } finally {
    active.delete(run.id);
    signal?.removeEventListener('abort', stop);
    if (ctrl.signal.aborted) run = { ...run, status: 'stopped', error: 'Stopped by user.' };
    // The run that started it says so for both.
    const tell = run.status === 'error' && !run.parent;
    if (tell) run = { ...run, alert: true };
    publish({ ...run, endedAt: Date.now() });
    pruneAgents();
    if (tell) void notifyWorkflow(run.id, `${run.workflow.name} failed`, run.error || 'A step failed.');
  }
  return run.error;
}

export function stopChatFlows(chatId: string) {
  for (const [id, ctrl] of active) if (get(id)?.chatId === chatId) ctrl.abort();
}

export function launchWorkflow(
  opts: LaunchOptions,
  retry?: FlowRun,
  linkMessage?: string,
  command?: string,
  /** Set when a step of another run starts it. */
  nested?: { parent: NonNullable<FlowRun['parent']>; signal: AbortSignal },
) {
  const source = retry?.workflow ?? useWorkflows.getState().workflows[opts.workflowId];
  const w = source && (JSON.parse(JSON.stringify(source)) as typeof source);
  if (!w) throw Error('Workflow not found.');
  validateGraph(w);
  const inputs = normalizeInputs(w, opts.inputs ?? {});
  const chats = useChats.getState();
  const chat = opts.chatId ? chats.conversations[opts.chatId] : undefined;
  if (opts.chatId && (!chat || runOf(chat) || chat.remote)) throw Error('Choose a local chat.');
  if (chat?.mode === 'plan') throw Error('Exit plan mode before running a workflow.');
  const projectId = chat ? chat.projectId : (opts.projectId ?? w.projectId);
  if ((opts.projectId && opts.projectId !== projectId) || (w.projectId && w.projectId !== projectId))
    throw Error('This workflow belongs to a different project.');
  const workspace = target(projectId);
  const key = revision(w, projectId);
  const own = !!useFlowHistory.getState().trusted[key];
  // The workflows it starts are approved with it.
  const others = unapproved(w, projectId);
  const trusted = own && !others.length;
  if (!trusted && nested) throw Error(`/${(own ? others[0] : w).slug} changed since this run was approved. Start a new run to review it.`);
  // A run cancelled in review has done nothing yet, and is simply reviewed again.
  if (!trusted && retry?.logs.length) throw Error(`/${(own ? others[0] : w).slug} changed since this run. Start a new run to review it.`);
  if (!trusted && opts.unattended)
    throw Error(`Review and trust /${w.slug}${own ? ` again, since /${others[0].slug}, which it starts, changed,` : ''} for ${workspace} on this device in Workflows before scheduling.`);
  // One started by another run keeps that run's model, and so stops like it if the chat's was changed.
  const picked = (nested && opts.model) || (chat ?? opts.model) || currentView().active;
  if (!picked) throw Error('Choose a chat model first.');
  const chatId =
    opts.chatId ??
    chats.create(picked.endpointId, picked.model, {
      projectId,
      scheduleId: opts.scheduleId,
      ...(currentView().memoryOff ? { memory: false as const } : {}),
    });
  if (!chat) chats.rename(chatId, w.name, true);
  const run: FlowRun = {
    id: uid(),
    workflow: w,
    projectId,
    workspace,
    inputs,
    chatId,
    revision: key,
    model: picked.model,
    endpointId: picked.endpointId,
    device: desktopConfig()?.name || selfDeviceId(),
    // A schedule's run has nobody to wait for.
    ...(w.questions && !opts.unattended ? { questions: true } : {}),
    ...(opts.unattended ? { unattended: true } : {}),
    ...(nested ? { parent: nested.parent } : {}),
    ...(others.length ? { nested: JSON.parse(JSON.stringify(others)) as typeof others } : {}),
    status: trusted ? 'running' : 'review',
    startedAt: Date.now(),
    logs: [],
  };
  if (command) chats.addMessage(chatId, { role: 'user', content: [{ type: 'text', text: command }], status: 'done' });
  if (linkMessage) {
    run.linked = true;
    run.messageId = linkMessage;
  } else if (!nested) {
    run.messageId = chats.addMessage(chatId, { role: 'assistant', workflowRunId: run.id, content: card(run), status: 'done' });
  }
  if (!trusted) publish(run);
  // Steps a retry reuses keep what their agents did.
  else if (retry) copyAgents(retry, run.id);
  return { chatId, runId: run.id, done: trusted ? start(run, retry?.logs, nested?.signal) : Promise.resolve('Review required') };
}
export const manualRun = engineSync('flow.run', (opts: LaunchOptions) => launchWorkflow(opts).runId);
export const reviewRun = engineSync('flow.review', (id: string, key: string, execute: boolean) => {
  const run = get(id);
  if (run?.status !== 'review' || key !== run.revision || revision(run.workflow, run.projectId) !== key)
    throw Error('This review is no longer current.');
  assertWorkspace(run);
  const current = useWorkflows.getState().workflows[run.workflow.id];
  if (!current || revision(current, run.projectId) !== key) throw Error('Workflow changed. Start a new run to review it.');
  // Only what was on show is approved: the workflows it starts must still be those.
  const shown = new Set((run.nested ?? []).map((n) => revision(n, run.projectId)));
  if (unapproved(current, run.projectId).some((n) => !shown.has(revision(n, run.projectId))))
    throw Error('A workflow it starts changed. Start a new run to review it.');
  useFlowHistory.setState((s) => ({ trusted: { ...s.trusted, ...Object.fromEntries([key, ...shown].map((k) => [k, true])) } }));
  const approved = { ...run, nested: undefined };
  if (execute) void start(approved);
  else publish({ ...approved, status: 'stopped', endedAt: Date.now(), trustOnly: true });
});
export const retryRun = engineSync('flow.retry', (id: string) => {
  const r = get(id);
  if (!r || !['error', 'interrupted', 'stopped'].includes(r.status)) throw Error('Cannot retry this run.');
  if (r.parent) throw Error('Retry the run that started this one: it carries on from here.');
  assertWorkspace(r);
  return launchWorkflow({ workflowId: r.workflow.id, chatId: r.chatId, inputs: r.inputs }, r).runId;
});
/** The user has opened a run that failed: it needs no more pointing out. */
export const seenRun = engineSync('flow.seen', (id: string) => {
  const r = get(id);
  if (r?.alert) recordRun({ ...r, alert: undefined });
});
export const stopRun = engineSync('flow.stop', (id: string) => {
  const r = get(id);
  if (r?.status === 'review') publish({ ...r, status: 'stopped', endedAt: Date.now() });
  active.get(id)?.abort();
});
