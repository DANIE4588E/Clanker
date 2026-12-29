import { engineAsync } from '@/platform/link';
import { useDevices } from '@/store/devices';
import { useFlowHistory } from '@/store/workflows';
import { RemoteDevice } from './client';

// Reopen a host run after reconnecting without syncing its inputs, logs or trust state.
export function listWorkflowRuns({ projectId }: { projectId?: string }) {
  const runs = useFlowHistory.getState().runs;
  return Object.values(runs)
    .filter((r) => r.projectId === projectId && (!r.parent || !runs[r.parent.runId]))
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, 50)
    .map((r) => ({ id: r.id, name: r.workflow.name, status: r.status, startedAt: r.startedAt, trustOnly: r.trustOnly }));
}

export const remoteHistory = engineAsync('flow.remoteHistory', async (deviceId: string, projectId?: string) => {
  const device = useDevices.getState().devices.find((item) => item.id === deviceId);
  if (device?.permission !== 'full') throw Error('Workflow history requires full access.');
  return new RemoteDevice(device).app<ReturnType<typeof listWorkflowRuns>>('workflow.history', { projectId });
});
