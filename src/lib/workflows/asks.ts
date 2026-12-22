import { useMemo } from 'react';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { ToolPart } from '../providers';
import { useFlowAgents, useFlowHistory } from '@/store/workflows';
import { questionsOf } from '../tools/ask';
import type { FlowRun, StepAgent } from './types';

/** Questions workflow agents are waiting on, and which runs need the user. */

export type StepAsk = { key: string; part: ToolPart };

/** The questions a run's agents wait on, by the log key of the step that asked. */
export function asksOf(agents: Record<string, StepAgent> | undefined): StepAsk[] {
  return Object.entries(agents ?? {}).flatMap(([key, a]) =>
    a.run.status === 'running'
      ? a.run.content.flatMap((p) => (p.type === 'tool' && p.name === 'ask_user' && p.status === 'running' ? [{ key, part: p }] : []))
      : [],
  );
}

/** A question with the run that asked it; `at` is the step of the run looked at that it came through. */
export type RunAsk = StepAsk & { runId: string; at: string };

/** The questions a run waits on, those of the runs its steps started included. */
export function runAsks(run: FlowRun, runs: Record<string, FlowRun>, agents: Record<string, Record<string, StepAgent>>): RunAsk[] {
  return [
    ...asksOf(agents[run.id]).map((a) => ({ ...a, runId: run.id, at: a.key })),
    ...run.logs.flatMap((l) => (l.child && l.status === 'running' && runs[l.child] ? runAsks(runs[l.child], runs, agents).map((a) => ({ ...a, at: l.key })) : [])),
  ];
}

export function useRunAsks(run: FlowRun): RunAsk[] {
  const runs = useFlowHistory((s) => s.runs);
  const agents = useFlowAgents((s) => s.runs);
  return useMemo(() => runAsks(run, runs, agents), [run, runs, agents]);
}

/** Whether the run waits on an answer, without following everything its agents do. */
export const useRunWaiting = (run: FlowRun) => useFlowAgents((s) => run.status === 'running' && runAsks(run, useFlowHistory.getState().runs, s.runs).length > 0);

export type FlowNotice = { id: string; runId: string; kind: 'question' | 'failure'; title: string; body: string };

/** Everything the user should be told of: questions first, then runs that failed unseen, newest first. */
export function useFlowNotices(): FlowNotice[] {
  // As text, so an agent streaming elsewhere changes nothing here.
  const asking = useFlowAgents(
    useShallow((s) => Object.entries(s.runs).flatMap(([id, agents]) => asksOf(agents).map((a) => JSON.stringify([id, a.part.id, questionsOf(a.part.input)[0]?.question ?? '']))))
  );
  const failed = useFlowHistory(useShallow((s) => Object.values(s.runs).filter((r) => r.alert)));
  const names = useFlowHistory(useShallow((s) => asking.map((a) => s.runs[JSON.parse(a)[0]]?.workflow.name ?? 'Workflow')));
  return useMemo(
    () => [
      ...asking.map((a, i): FlowNotice => {
        const [runId, id, question] = JSON.parse(a) as string[];
        return { id, runId, kind: 'question', title: `${names[i]} has a question`, body: question };
      }),
      ...[...failed]
        .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
        .map((r): FlowNotice => ({ id: `failed:${r.id}`, runId: r.id, kind: 'failure', title: `${r.workflow.name} ${r.status === 'interrupted' ? 'was interrupted' : 'failed'}`, body: r.error ?? '' })),
    ],
    [asking, failed, names],
  );
}

/** Runs open on this page now, which need no notice of their own. */
export const useViewedRuns = create<{ ids: Record<string, number> }>(() => ({ ids: {} }));
export function viewRun(id: string) {
  const add = (n: number) => useViewedRuns.setState((s) => ({ ids: { ...s.ids, [id]: (s.ids[id] ?? 0) + n } }));
  add(1);
  return () => add(-1);
}

/** Whether the run, or one it is part of, is open. */
export function runViewed(id: string, viewed: Record<string, number>): boolean {
  if (viewed[id]) return true;
  const parent = useFlowHistory.getState().runs[id]?.parent;
  return !!parent && runViewed(parent.runId, viewed);
}

/** A log key's place in the graph: the ids of the loops it is in, then its own, without the turns. */
export const stepPath = (key: string) => key.split('/').filter((_, i) => i % 2 === 0);

/** Which turn of its loops a log key is from ("2", or "2.1" when nested); empty outside a loop. */
export const stepTurn = (key: string) =>
  key
    .split('/')
    .filter((_, i) => i % 2 === 1)
    .map((n) => Number(n) + 1)
    .join('.');

/** The step of the run's workflow a log key is about. */
export function stepAt(run: Pick<FlowRun, 'workflow'>, key: string) {
  const path = stepPath(key);
  let steps = run.workflow.steps;
  for (const [i, id] of path.entries()) {
    const step = steps.find((s) => s.id === id);
    if (!step || i === path.length - 1) return step;
    steps = step.loop?.graph.steps ?? [];
  }
  return undefined;
}
