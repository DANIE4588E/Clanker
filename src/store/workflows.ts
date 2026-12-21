import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { mirror } from '@/lib/mirror';
import { jsonFileStorage } from '@/lib/storage';
import type { Workflow, FlowRun } from '@/lib/workflows/types';

interface Definitions {
  workflows: Record<string, Workflow>;
  put: (w: Workflow) => void;
  remove: (id: string) => void;
}
export const useWorkflows = create<Definitions>()(
  persist(
    (set) => ({
      workflows: {},
      put: (w) => set((s) => ({ workflows: { ...s.workflows, [w.id]: w } })),
      remove: (id) =>
        set((s) => {
          const { [id]: _, ...workflows } = s.workflows;
          return { workflows };
        }),
    }),
    { name: 'workflows', storage: jsonFileStorage, partialize: (s) => ({ workflows: s.workflows }) },
  ),
);
mirror('workflows', useWorkflows);

// Never register this store as a device sync source. A paired device cannot confer trust.
interface History {
  runs: Record<string, FlowRun>;
  trusted: Record<string, boolean>;
}
export const useFlowHistory = create<History>()(
  persist(() => ({ runs: {}, trusted: {} }), {
    name: 'workflow-history',
    storage: jsonFileStorage,
    merge: (data, current) => {
      const saved = data as History | undefined;
      const runs = Object.fromEntries(
        Object.entries(saved?.runs ?? {}).map(([id, r]) => [
          id,
          r.status !== 'running'
            ? r
            : {
                ...r,
                status: 'interrupted' as const,
                endedAt: Date.now(),
                error: 'Clanker closed during execution. Check for partial changes before retrying.',
                logs: r.logs.map((l) => (l.status === 'running' ? { ...l, status: 'stopped' as const } : l)),
              },
        ]),
      );
      return { runs: { ...runs, ...current.runs }, trusted: { ...saved?.trusted, ...current.trusted } };
    },
  }),
);
mirror('workflow-history', useFlowHistory);

export function recordRun(run: FlowRun) {
  useFlowHistory.setState((s) => {
    const runs = { ...s.runs, [run.id]: run };
    const completed = Object.values(runs)
      .filter((r) => r.endedAt)
      .sort((a, b) => b.startedAt - a.startedAt);
    let size = 0;
    completed.forEach((r, i) => {
      size += r.logs.reduce((n, l) => n + (l.output?.length ?? 0), 0);
      if (i >= 40 || (i > 0 && size > 2_000_000)) delete runs[r.id];
    });
    return { runs };
  });
}
