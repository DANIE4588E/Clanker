import { create } from 'zustand';
import { mirror } from '@/lib/mirror';
import { uid } from '@/lib/storage';
import { agentName, clipText, type SwarmMessageKind, type SwarmRun } from '@/lib/swarm/core';

/**
 * /megaswarm runs and their shared message board. The orchestrator publishes each state change
 * here, the board tool reads and posts here, and the chat's swarm card and the workbench's Swarm
 * board tab render from here. Kept in the page's own storage like the workbench: a live run is
 * owned by the engine running it, and a run interrupted by closing the app is revived as stopped.
 */

const KEY = 'clanker-swarms';
const MAX_RUNS = 30;
const TERMINAL = new Set(['done', 'stopped', 'error']);
const storage = () => (typeof localStorage === 'undefined' ? null : localStorage);

const cloneRun = (run: SwarmRun): SwarmRun => JSON.parse(JSON.stringify(run)) as SwarmRun;

function revive(run: SwarmRun): SwarmRun {
  if (TERMINAL.has(run.status)) return run;
  const at = run.finishedAt ?? Date.now();
  const messages = [...(run.messages ?? [])];
  messages.push({
    id: `m${(run.seq ?? messages.length) + 1}`,
    seq: (run.seq ?? messages.length) + 1,
    at,
    from: 'system',
    fromName: 'Swarm',
    kind: 'system',
    text: 'Interrupted when the app closed.',
  });
  return {
    ...run,
    status: 'stopped',
    phase: 'Interrupted',
    finishedAt: at,
    summary: 'Interrupted when the app closed.',
    seq: (run.seq ?? messages.length) + 1,
    messages,
    tasks: Object.fromEntries(
      Object.entries(run.tasks ?? {}).map(([id, t]) => [
        id,
        ['todo', 'running', 'blocked'].includes(t.status) ? { ...t, status: 'skipped' as const, error: t.error || 'Interrupted when the app closed.' } : t,
      ])
    ),
    agents: (run.agents ?? []).map((a) => (a.status === 'done' || a.status === 'stopped' ? a : { ...a, status: 'stopped' as const, taskId: undefined, finishedAt: at })),
  };
}

function load(): { runs: Record<string, SwarmRun>; active: Record<string, string> } {
  try {
    const raw = storage()?.getItem(KEY);
    if (!raw) return { runs: {}, active: {} };
    const saved = JSON.parse(raw) as { runs?: Record<string, SwarmRun>; active?: Record<string, string> };
    const runs = Object.fromEntries(Object.entries(saved.runs ?? {}).map(([id, run]) => [id, revive(run)]));
    const active: Record<string, string> = {};
    for (const [chatId, runId] of Object.entries(saved.active ?? {})) if (runs[runId]) active[chatId] = runId;
    return { runs, active };
  } catch {
    return { runs: {}, active: {} };
  }
}

interface SwarmsState {
  runs: Record<string, SwarmRun>;
  /** The run shown for each chat: the one last started there. */
  active: Record<string, string>;
  /** Starts tracking `run` and makes it the chat's current swarm. */
  create: (run: SwarmRun) => void;
  /** Replaces a run (used by the runtime for non-mutating updates such as final stats). */
  put: (run: SwarmRun) => void;
  /** Applies `fn` to a deep copy of the latest run, stores it, and returns the new run. */
  update: (runId: string, fn: (draft: SwarmRun) => void) => SwarmRun | undefined;
  /** Adds a board message from an agent or the app; returns its board sequence number. */
  post: (runId: string, from: string, kind: SwarmMessageKind, text: string, taskId?: string) => number;
  /** Records a worker's blocker on the board and on its task; the worker then ends its turn. */
  block: (runId: string, taskId: string, from: string, reason: string) => void;
  setActive: (chatId: string, runId: string | undefined) => void;
  save: () => void;
}

export const useSwarms = create<SwarmsState>()((set, get) => {
  const save = () => {
    const all = Object.values(get().runs).sort((a, b) => b.createdAt - a.createdAt);
    // Drop the oldest runs when storage is tight; the newest run always gets its chance.
    for (let n = Math.min(all.length, MAX_RUNS); ; n = Math.floor(n / 2)) {
      try {
        const runs = Object.fromEntries(all.slice(0, n).map((r) => [r.id, r]));
        const active = Object.fromEntries(Object.entries(get().active).filter(([, id]) => runs[id]));
        storage()?.setItem(KEY, JSON.stringify({ runs, active }));
        return;
      } catch {
        if (n <= 1) return;
      }
    }
  };
  return {
    ...load(),
    create: (run) => {
      set((s) => {
        const runs = { ...s.runs, [run.id]: run };
        // Keep memory bounded even before save trims storage.
        const ids = Object.values(runs).sort((a, b) => b.createdAt - a.createdAt);
        const kept = Object.fromEntries(ids.slice(0, MAX_RUNS + 10).map((r) => [r.id, r]));
        return { runs: kept, active: { ...s.active, [run.conversationId]: run.id } };
      });
      save();
    },
    put: (run) => {
      set((s) => ({ runs: { ...s.runs, [run.id]: run } }));
      if (TERMINAL.has(run.status)) save();
    },
    update: (runId, fn) => {
      const current = get().runs[runId];
      if (!current) return undefined;
      const draft = cloneRun(current);
      fn(draft);
      set((s) => ({ runs: { ...s.runs, [runId]: draft } }));
      // Saves are cheap at board/state granularity and keep progress if the app closes mid-run.
      save();
      return draft;
    },
    post: (runId, from, kind, text, taskId) => {
      let seq = 0;
      get().update(runId, (draft) => {
        draft.seq = (draft.seq ?? draft.messages.length) + 1;
        seq = draft.seq;
        draft.messages.push({
          id: `m${seq}`,
          seq,
          at: Date.now(),
          from,
          fromName: agentName(draft, from),
          kind,
          ...(taskId ? { taskId } : {}),
          text: clipText(text, 560),
        });
        if (draft.messages.length > 240) draft.messages = draft.messages.slice(-240);
      });
      return seq;
    },
    block: (runId, taskId, from, reason) => {
      get().update(runId, (draft) => {
        const task = draft.tasks[taskId];
        if (task) task.blockedReason = clipText(reason, 400);
        draft.seq = (draft.seq ?? draft.messages.length) + 1;
        draft.messages.push({
          id: `m${draft.seq}`,
          seq: draft.seq,
          at: Date.now(),
          from,
          fromName: agentName(draft, from),
          kind: 'blocker',
          taskId,
          text: clipText(`Blocked on ${taskId}: ${reason}`, 560),
        });
      });
    },
    setActive: (chatId, runId) => {
      set((s) => {
        const active = { ...s.active };
        if (runId) active[chatId] = runId;
        else delete active[chatId];
        return { active };
      });
      save();
    },
    save,
  };
});

mirror('swarms', useSwarms);

/** The chat's current swarm: the one last started there, else its newest stored run. */
export function swarmForChat(state: Pick<SwarmsState, 'runs' | 'active'>, chatId: string | null | undefined): SwarmRun | undefined {
  if (!chatId) return undefined;
  const id = state.active[chatId];
  if (id && state.runs[id]) return state.runs[id];
  let latest: SwarmRun | undefined;
  for (const run of Object.values(state.runs)) if (run.conversationId === chatId && (!latest || run.createdAt > latest.createdAt)) latest = run;
  return latest;
}

/** All runs of a chat, newest first, for the board's history switcher. */
export function runsForChat(state: Pick<SwarmsState, 'runs'>, chatId: string | null | undefined): SwarmRun[] {
  if (!chatId) return [];
  return Object.values(state.runs)
    .filter((r) => r.conversationId === chatId)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export const newSwarmId = () => `sw_${uid()}`;
