import { engineAsync } from '@/platform/link';
import { useChats } from '@/store/chats';
import { selfDeviceId, useDevices } from '@/store/devices';
import { useProjects } from '@/store/projects';
import { useFlowAgents, useFlowHistory, useWorkflows } from '@/store/workflows';
import { sha256Hex } from '../remote/signing';
import { uid } from '../storage';
import { currentView, underView } from '../view';
import { runAsks } from '../workflows/asks';
import { launchWorkflow } from '../workflows/launch';
import { nestedFlows } from '../workflows/library';
import type { FlowRun, Values } from '../workflows/types';
import { RemoteDevice } from './client';
import { canonical } from './merge';
import { projectHost } from './owner';
import { runOf } from './runs';

// Only a receipt crosses the wire. The graph, approvals, agents and abort controller belong to the host.
export type RunReceipt = Pick<FlowRun, 'id' | 'chatId' | 'status' | 'startedAt'> & { name: string; steps: string[]; waiting: boolean };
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

// RemoteDevice may resend a POST after losing the reply on a network switch.
const accepted = new Map<string, RunReceipt>();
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
  'workflow.status': ({ runId }: { runId: string }) => {
    const run = useFlowHistory.getState().runs[runId];
    if (!run) throw Error('Run not found on this device.');
    return receipt(run);
  },
};

function client(deviceId: string) {
  const device = useDevices.getState().devices.find((d) => d.id === deviceId);
  if (!device || device.permission !== 'full') throw Error('Running workflows requires a paired device with full access.');
  return new RemoteDevice(device);
}

export const remoteStatus = engineAsync('flow.remoteStatus', (deviceId: string, runId: string) =>
  client(deviceId).app<RunReceipt>('workflow.status', { runId }));

export const remoteRun = engineAsync('flow.remoteRun', async (deviceId: string, opts: Scope & { workflowId: string; inputs: Values }) => {
  const request: Start = { ...opts, fingerprint: fingerprint(opts.workflowId), requestId: uid(), memoryOff: currentView().memoryOff };
  const remote = client(deviceId);
  const { prepareWorkflowChat, showWorkflowChat } = await import('./hosted');
  if (opts.chatId) await prepareWorkflowChat(opts.chatId, remote.device);
  const ack = await remote.app<RunReceipt>('workflow.start', request);
  void showWorkflowChat(ack.chatId, remote.device).catch(() => {});
  return ack;
});
