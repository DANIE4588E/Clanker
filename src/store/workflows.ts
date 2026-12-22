import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { mirror } from '@/lib/mirror';
import { interruptContent } from '@/lib/chatIndex';
import { jsonFileStorage, splitJsonFileStorage } from '@/lib/storage';
import type { Workflow, FlowRun, StepAgent } from '@/lib/workflows/types';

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
                alert: !r.parent,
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
    // A run and those its steps started count as one, and are kept or dropped together.
    const families = new Map<string, FlowRun[]>();
    for (const r of Object.values(runs)) {
      let top = r;
      while (top.parent && runs[top.parent.runId]) top = runs[top.parent.runId];
      families.set(top.id, [...(families.get(top.id) ?? []), r]);
    }
    const completed = [...families]
      .filter(([id]) => runs[id].endedAt)
      .sort(([a], [b]) => runs[b].startedAt - runs[a].startedAt);
    let size = 0;
    completed.forEach(([, family], i) => {
      for (const r of family) size += r.logs.reduce((n, l) => n + (l.output?.length ?? 0), 0);
      if (i >= 40 || (i > 0 && size > 2_000_000)) for (const r of family) delete runs[r.id];
    });
    return { runs };
  });
}

// ---- What the agents of a run did --------------------------------------------------------------

/**
 * Each run's agents, by run and then by the step's log key. Apart from the history, and a file per
 * run, since a transcript is far bigger than a log and changes several times a second while its
 * agent works. Like the history, it stays on the device that ran it.
 */
interface Agents {
  runs: Record<string, Record<string, StepAgent>>;
}
/** An agent the app lost by closing: stopped, with what it was doing cut short. */
const settledAgent = (a: StepAgent): StepAgent =>
  a.run.status !== 'running' && a.run.status !== 'queued'
    ? a
    : { ...a, run: { ...a.run, status: 'stopped', content: interruptContent(a.run.content), finishedAt: a.run.finishedAt ?? Date.now() } };

export const useFlowAgents = create<Agents>()(
  persist(() => ({ runs: {} }), {
    name: 'workflow-agents',
    storage: splitJsonFileStorage('runs'),
    merge: (data, current) => {
      const saved = (data as Agents | undefined)?.runs ?? {};
      const runs = Object.fromEntries(
        Object.entries(saved).map(([id, agents]) => [
          id,
          Object.values(agents).some((a) => settledAgent(a) !== a)
            ? Object.fromEntries(Object.entries(agents).map(([key, a]) => [key, settledAgent(a)]))
            : agents,
        ]),
      );
      return { runs: { ...runs, ...current.runs } };
    },
  }),
);
mirror('workflow-agents', useFlowAgents);

export function recordAgent(runId: string, key: string, agent: StepAgent) {
  useFlowAgents.setState((s) => ({ runs: { ...s.runs, [runId]: { ...s.runs[runId], [key]: agent } } }));
}

/** Gives a retry the transcripts of the steps it reuses. */
export function copyAgents(from: FlowRun, to: string) {
  const old = useFlowAgents.getState().runs[from.id] ?? {};
  const kept = from.logs.flatMap((l) => (l.status === 'done' && old[l.key] ? [[l.key, old[l.key]] as const] : []));
  if (kept.length) useFlowAgents.setState((s) => ({ runs: { ...s.runs, [to]: Object.fromEntries(kept) } }));
}

const AGENTS_MAX_CHARS = 4_000_000;

/** Drops the transcripts of runs that are gone, and the oldest once they add up to too much. */
export function pruneAgents() {
  const { runs: history } = useFlowHistory.getState();
  const { runs } = useFlowAgents.getState();
  const ids = Object.keys(runs)
    .filter((id) => history[id])
    .sort((a, b) => history[b].startedAt - history[a].startedAt);
  let size = 0;
  const keep = ids.filter((id, i) => {
    size += JSON.stringify(runs[id]).length;
    return i === 0 || !history[id].endedAt || size <= AGENTS_MAX_CHARS;
  });
  if (keep.length < Object.keys(runs).length) useFlowAgents.setState({ runs: Object.fromEntries(keep.map((id) => [id, runs[id]])) });
}
