import { engineAsync } from '@/platform/link';
import { useChats } from '@/store/chats';
import { selfDeviceId, useDevices } from '@/store/devices';
import { useProjects } from '@/store/projects';
import { useFlowAgents, useFlowHistory, useWorkflows } from '@/store/workflows';
import { sha256Hex } from '../remote/signing';
import { uid } from '../storage';
import { answerQuestions, questionsOf, skipQuestions } from '../tools/ask';
import { currentView, underView } from '../view';
import { runAsks } from '../workflows/asks';
import { launchWorkflow, retryRun, reviewRun, stopRun } from '../workflows/launch';
import { nestedFlows } from '../workflows/library';
import type { FlowRun, StepAgent, Values } from '../workflows/types';
import { RemoteDevice } from './client';
import { canonical } from './merge';
import { projectHost } from './owner';
import { runOf } from './runs';

// Only a receipt crosses the wire for the original start/status API. The graph, approvals, agents
// and abort controller belong to the host.
export type RunReceipt = Pick<FlowRun, 'id' | 'chatId' | 'status' | 'startedAt'> & { name: string; steps: string[]; waiting: boolean };
/** A point-in-time view of a run and the runs/agents its steps started. */
export type RemoteRunDetails = {
  run: FlowRun;
  runs: Record<string, FlowRun>;
  agents: Record<string, Record<string, StepAgent>>;
};
type Scope = { projectId?: string; chatId?: string };
type Start = Scope & { workflowId: string; inputs: Values; requestId: string; fingerprint: string; memoryOff: boolean };

function fingerprint(id: string) {
  const w = useWorkflows.getState().workflows[id];
  if (!w) throw Error('Workflow not found. Sync both devices first.');
  return sha256Hex(canonical([w, ...nestedFlows(w)]));
}

function receipt(r: FlowRun): RunReceipt {
  return {
    id: r.id, chatId: r.chatId, name: r.workflow.name, status: r.status, startedAt: r.startedAt,
    steps: r.logs.filter((l) => l.status === 'running').map((l) => l.title),
    waiting: r.status === 'running' && !!runAsks(r, useFlowHistory.getState().runs, useFlowAgents.getState().runs).length,
  };
}

/** The host, not the caller, decides which run a request names and what it may change. */
function requestedRun(request: unknown): FlowRun {
  const runId = request && typeof request === 'object' ? (request as { runId?: unknown }).runId : undefined;
  if (typeof runId !== 'string' || !runId) throw Error('Missing workflow run ID.');
  const run = useFlowHistory.getState().runs[runId];
  if (!run) throw Error('Run not found on this device.');
  return run;
}

/** Keep the payload to this run's family; agent transcripts can otherwise be very large. */
function details(runId: string): RemoteRunDetails {
  const runs = useFlowHistory.getState().runs;
  const run = runs[runId];
  if (!run) throw Error('Run not found on this device.');
  const agents = useFlowAgents.getState().runs;
  const included = new Set<string>([runId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const candidate of Object.values(runs)) {
      if (candidate.parent && included.has(candidate.parent.runId) && !included.has(candidate.id)) {
        included.add(candidate.id);
        changed = true;
      }
    }
  }
  const selectedRuns: Record<string, FlowRun> = {};
  const selectedAgents: Record<string, Record<string, StepAgent>> = {};
  for (const id of included) {
    selectedRuns[id] = runs[id];
    selectedAgents[id] = agents[id] ?? {};
  }
  return { run, runs: selectedRuns, agents: selectedAgents };
}

// RemoteDevice may resend a POST after losing the reply on a network switch.
const accepted = new Map<string, RunReceipt>();
// Only run IDs are retained; a retried POST gets a fresh details snapshot, not a cached transcript.
const actionAccepted = new Map<string, string>();

function actionKey(from: { id: string } | undefined, request: unknown) {
  const requestId = request && typeof request === 'object' ? (request as { requestId?: unknown }).requestId : undefined;
  if (requestId !== undefined && (typeof requestId !== 'string' || !requestId)) throw Error('Invalid workflow request ID.');
  return from && typeof requestId === 'string' ? JSON.stringify([from.id, requestId]) : undefined;
}

/** Actions are idempotent when a caller supplies a request ID, just like workflow.start. */
function actionResult(from: { id: string } | undefined, request: unknown, runId: string, act: () => void): RemoteRunDetails {
  const key = actionKey(from, request);
  const previous = key ? actionAccepted.get(key) : undefined;
  if (previous !== undefined) return details(previous);
  act();
  const result = details(runId);
  if (key) {
    actionAccepted.set(key, runId);
    if (actionAccepted.size > 512) actionAccepted.delete(actionAccepted.keys().next().value!);
  }
  return result;
}

export const workflowHandlers = {
  'workflow.start': (request: Start, from: { id: string }) => {
    const { projectId, chatId, workflowId, inputs, requestId } = request;
    if (!requestId || typeof requestId !== 'string') throw Error('Missing workflow request ID.');
    const key = JSON.stringify([from.id, requestId]);
    const previous = accepted.get(key);
    if (previous) return previous;
    const project = projectId ? useProjects.getState().projects[projectId] : undefined;
    if (projectId && !project) throw Error('Project not found on the host. Sync both devices first.');
    const chat = chatId ? useChats.getState().conversations[chatId] : undefined;
    if (chatId && (!chat || chat.projectId !== projectId || runOf(chat))) throw Error('This chat is not available on the host.');
    if (fingerprint(workflowId) !== request.fingerprint) throw Error('Workflow versions differ. Sync both devices before starting.');
    // Never await done: the request ends as soon as the host owns the run, including any review.
    const result = underView({ ...currentView(), backend: 'local', device: null, memoryOff: request.memoryOff === true }, () =>
      launchWorkflow({ workflowId, projectId, chatId, inputs }));
    if (!chatId && !projectHost(project)) useChats.getState().setRunsOn(result.chatId, selfDeviceId());
    const ack = receipt(useFlowHistory.getState().runs[result.runId]);
    accepted.set(key, ack);
    if (accepted.size > 512) accepted.delete(accepted.keys().next().value!);
    return ack;
  },
  'workflow.status': (request: unknown) => receipt(requestedRun(request)),
  'workflow.details': (request: unknown) => details(requestedRun(request).id),
  'workflow.retry': (request: { runId: string; requestId: string }, from: { id: string }) => {
    const key = actionKey(from, request);
    if (!key) throw Error('Missing workflow request ID.');
    const previous = accepted.get(key);
    if (previous) return previous;
    const source = requestedRun(request);
    const id = underView({ ...currentView(), backend: 'local', device: null }, () => retryRun(source.id));
    const ack = receipt(useFlowHistory.getState().runs[id]);
    accepted.set(key, ack);
    if (accepted.size > 512) accepted.delete(accepted.keys().next().value!);
    return ack;
  },
  'workflow.stop': (request: unknown, from?: { id: string }) => {
    const run = requestedRun(request);
    return actionResult(from, request, run.id, () => stopRun(run.id));
  },
  'workflow.review': (request: unknown, from?: { id: string }) => {
    const run = requestedRun(request);
    return actionResult(from, request, run.id, () => {
      const current = requestedRun(request);
      const { revision, execute } = request as { revision?: unknown; execute?: unknown };
      if (current.status !== 'review') throw Error('This run is not waiting for review.');
      if (typeof revision !== 'string' || revision !== current.revision || typeof execute !== 'boolean') throw Error('This review is no longer current.');
      // reviewRun checks the current graph, nested approvals and workspace on the host.
      reviewRun(current.id, current.revision, execute);
    });
  },
  'workflow.answer': (request: unknown, from?: { id: string }) => {
    const run = requestedRun(request);
    return actionResult(from, request, run.id, () => {
      const current = requestedRun(request);
      const { partId, answers } = request as { partId?: unknown; answers?: unknown };
      if (current.status !== 'running') throw Error('This run is not waiting for an answer.');
      if (typeof partId !== 'string' || !partId) throw Error('Missing workflow question ID.');
      if (answers !== null && (!Array.isArray(answers) || answers.some((a) => typeof a !== 'string'))) throw Error('Invalid workflow answers.');
      const ask = runAsks(current, useFlowHistory.getState().runs, useFlowAgents.getState().runs).find((a) => a.part.id === partId);
      if (!ask) throw Error('This question is no longer waiting.');
      if (answers === null) skipQuestions(partId);
      else {
        if (answers.length !== questionsOf(ask.part.input).length) throw Error('Wrong number of answers.');
        answerQuestions(partId, answers as string[]);
      }
    });
  },
};

function client(deviceId: string) {
  const device = useDevices.getState().devices.find((d) => d.id === deviceId);
  if (!device || device.permission !== 'full') throw Error('Running workflows requires a paired device with full access.');
  return new RemoteDevice(device);
}

export const remoteStatus = engineAsync('flow.remoteStatus', (deviceId: string, runId: string) =>
  client(deviceId).app<RunReceipt>('workflow.status', { runId }));

export const remoteDetails = engineAsync('flow.remoteDetails', (deviceId: string, runId: string) =>
  client(deviceId).app<RemoteRunDetails>('workflow.details', { runId }));

export const remoteRetry = engineAsync('flow.remoteRetry', async (deviceId: string, runId: string) => {
  const host = client(deviceId);
  const ack = await host.app<RunReceipt>('workflow.retry', { runId, requestId: uid() });
  const { showWorkflowChat } = await import('./hosted');
  void showWorkflowChat(ack.chatId, host.device).catch(() => {});
  return ack;
});

export const remoteStop = engineAsync('flow.remoteStop', (deviceId: string, runId: string) =>
  client(deviceId).app<RemoteRunDetails>('workflow.stop', { runId, requestId: uid() }));

export const remoteReview = engineAsync('flow.remoteReview', (deviceId: string, runId: string, revision: string, execute: boolean) =>
  client(deviceId).app<RemoteRunDetails>('workflow.review', { runId, revision, execute, requestId: uid() }));

export const remoteAnswer = engineAsync('flow.remoteAnswer', (deviceId: string, runId: string, partId: string, answers: string[] | null) =>
  client(deviceId).app<RemoteRunDetails>('workflow.answer', { runId, partId, answers, requestId: uid() }));

export const remoteRun = engineAsync('flow.remoteRun', async (deviceId: string, opts: Scope & { workflowId: string; inputs: Values }) => {
  const request: Start = { ...opts, fingerprint: fingerprint(opts.workflowId), requestId: uid(), memoryOff: currentView().memoryOff };
  const remote = client(deviceId);
  const { prepareWorkflowChat, showWorkflowChat } = await import('./hosted');
  if (opts.chatId) await prepareWorkflowChat(opts.chatId, remote.device);
  const ack = await remote.app<RunReceipt>('workflow.start', request);
  void showWorkflowChat(ack.chatId, remote.device).catch(() => {});
  return ack;
});
