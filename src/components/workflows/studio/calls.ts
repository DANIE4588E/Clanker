import { createContext, useContext, useMemo } from 'react';
import type { Workflow } from '@/lib/workflows/types';
import { useWorkflows } from '@/store/workflows';

/** The workflow being edited, for the blocks that start others. */
export const EditedFlow = createContext<Pick<Workflow, 'id' | 'projectId'>>({ id: '' });

/** The workflows a step of the edited one may start: global ones and its project's, but not itself. */
export function useCallable(): Workflow[] {
  const { id, projectId } = useContext(EditedFlow);
  const all = useWorkflows((s) => s.workflows);
  return useMemo(
    () =>
      Object.values(all)
        .filter((w) => w.id !== id && (!w.projectId || w.projectId === projectId))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [all, id, projectId],
  );
}

/** What a workflow step runs, in words. */
export function useCalledName(id: string | undefined): string {
  const w = useWorkflows((s) => (id ? s.workflows[id] : undefined));
  return w ? `${w.name} (/${w.slug})` : id ? 'A workflow that isn’t on this device' : '';
}
