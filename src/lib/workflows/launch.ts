import { runOf } from '../devices/runs';
import { engineSync } from '@/platform/link';
import { desktopConfig } from '@/platform/desktop';
import { useChats } from '@/store/chats';
import { selfDeviceId } from '@/store/devices';
import { useSettings } from '@/store/settings';
import { recordRun, useFlowHistory, useWorkflows } from '@/store/workflows';
import { uid } from '../storage';
import { currentView } from '../view';
import { validateGraph, runGraph } from './graph';
import { normalizeInputs } from './inputs';
import { revision, target } from './library';
import type { FlowRun, LaunchOptions, StepLog } from './types';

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
async function start(r: FlowRun, previous?: StepLog[]): Promise<string | undefined> {
  const ctrl = new AbortController();
  active.set(r.id, ctrl);
  let run: FlowRun = { ...r, status: 'running', startedAt: Date.now() };
  publish(run);
  try {
    const { executeStep } = await import('./execute');
    await runGraph(run.workflow, run.inputs, {
      previous,
      signal: ctrl.signal,
      parallel: Math.max(1, useSettings.getState().subagentParallelism),
      execute: (step, data, signal) => {
        assertWorkspace(run);
        if (step.kind === 'agent') {
          const settings = useSettings.getState();
          if (settings.subagentParallelism < 1 || settings.disabledTools.includes('spawn_agent'))
            throw Error('Enable subagents in Settings to run agent steps.');
        }
        return executeStep(run.chatId, run.id, step, data, signal);
      },
      log: (event) => {
        const logs = run.logs.slice();
        const index = logs.findIndex((l) => l.key === event.key);
        logs[index === -1 ? logs.length : index] = { ...event };
        run = { ...run, logs };
        recordRun(run);
      },
    });
    run = { ...run, status: 'done' };
  } catch (e) {
    run = { ...run, status: 'error', error: e instanceof Error ? e.message : String(e) };
  } finally {
    active.delete(run.id);
    if (ctrl.signal.aborted) run = { ...run, status: 'stopped', error: 'Stopped by user.' };
    publish({ ...run, endedAt: Date.now() });
  }
  return run.error;
}

export function stopChatFlows(chatId: string) {
  for (const [id, ctrl] of active) if (get(id)?.chatId === chatId) ctrl.abort();
}

export function launchWorkflow(opts: LaunchOptions, retry?: FlowRun, linkMessage?: string, command?: string) {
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
  const trusted = !!useFlowHistory.getState().trusted[key];
  if (!trusted && opts.unattended)
    throw Error(`Review and trust /${w.slug} for ${workspace} on this device in Workflows before scheduling.`);
  const picked = chat ?? opts.model ?? currentView().active;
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
    status: trusted ? 'running' : 'review',
    startedAt: Date.now(),
    logs: [],
  };
  if (command) chats.addMessage(chatId, { role: 'user', content: [{ type: 'text', text: command }], status: 'done' });
  if (linkMessage) {
    run.linked = true;
    run.messageId = linkMessage;
  } else {
    run.messageId = chats.addMessage(chatId, { role: 'assistant', workflowRunId: run.id, content: card(run), status: 'done' });
  }
  if (!trusted) publish(run);
  return { chatId, runId: run.id, done: trusted ? start(run, retry?.logs) : Promise.resolve('Review required') };
}
export const manualRun = engineSync('flow.run', (opts: LaunchOptions) => launchWorkflow(opts).runId);
export const reviewRun = engineSync('flow.review', (id: string, key: string, execute: boolean) => {
  const run = get(id);
  if (run?.status !== 'review' || key !== run.revision || revision(run.workflow, run.projectId) !== key)
    throw Error('This review is no longer current.');
  assertWorkspace(run);
  const current = useWorkflows.getState().workflows[run.workflow.id];
  if (!current || revision(current, run.projectId) !== key) throw Error('Workflow changed. Start a new run to review it.');
  useFlowHistory.setState((s) => ({ trusted: { ...s.trusted, [key]: true } }));
  if (execute) void start(run);
  else publish({ ...run, status: 'stopped', endedAt: Date.now(), trustOnly: true });
});
export const retryRun = engineSync('flow.retry', (id: string) => {
  const r = get(id);
  if (!r || !['error', 'interrupted', 'stopped'].includes(r.status)) throw Error('Cannot retry this run.');
  assertWorkspace(r);
  return launchWorkflow({ workflowId: r.workflow.id, chatId: r.chatId, inputs: r.inputs }, r).runId;
});
export const stopRun = engineSync('flow.stop', (id: string) => {
  const r = get(id);
  if (r?.status === 'review') publish({ ...r, status: 'stopped', endedAt: Date.now() });
  active.get(id)?.abort();
});
