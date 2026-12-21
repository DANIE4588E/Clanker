import { engineSync } from '@/platform/link';
import { useWorkflows } from '@/store/workflows';
import { useProjects } from '@/store/projects';
import { selfDeviceId } from '@/store/devices';
import { sha256Hex } from '../remote/signing';
import { projectHost } from '../devices/owner';
import { validateGraph } from './graph';
import { checkNames } from './inputs';
import type { Workflow } from './types';

export function target(projectId?: string) {
  if (!projectId) return 'Chat workspace';
  const project = useProjects.getState().projects[projectId];
  if (!project) throw Error('The target project no longer exists.');
  const host = projectHost(project);
  const folder = project.folders?.[selfDeviceId()];
  if ((host && host !== selfDeviceId()) || (!folder && Object.values(project.folders ?? {}).some(Boolean)))
    throw Error('Open this workflow on the computer that owns this project folder.');
  return folder || project.name;
}

export function revision(w: Workflow, projectId?: string) {
  const { updatedAt: _, ...definition } = w;
  // Agent edits and sync can reorder object fields. Array order (including positional inputs) matters.
  return sha256Hex(
    JSON.stringify([selfDeviceId(), projectId, target(projectId), definition], (k, v) => {
      if (k === 'x' || k === 'y') return undefined;
      return v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((key) => [key, v[key]]),
          )
        : v;
    }),
  );
}
export const saveWorkflow = engineSync('flow.save', (w: Workflow) => {
  checkNames(w);
  target(w.projectId);
  validateGraph(w);
  const store = useWorkflows.getState();
  if (store.workflows[w.id] && store.workflows[w.id].updatedAt !== w.updatedAt)
    throw Error('This workflow changed. Reopen it before saving.');
  if (
    Object.values(store.workflows).some(
      (other) => other.id !== w.id && other.slug === w.slug && (!w.projectId || !other.projectId || other.projectId === w.projectId),
    )
  )
    throw Error(`/${w.slug} already exists. Choose another command.`);
  const saved = { ...w, updatedAt: Date.now() };
  store.put(saved);
  return saved;
});
