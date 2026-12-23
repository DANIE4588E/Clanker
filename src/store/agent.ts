import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { emptyState, type Agent, type AgentConfig, type AgentState } from '@/lib/agent/core';
import { mirror } from '@/lib/mirror';
import { jsonFileStorage } from '@/lib/storage';

/**
 * The always-on agent (lib/agent): its settings, which any device may change, and what it has going
 * on, which only the device it lives on does. The two are stamped apart, so changing a setting on the
 * phone while the agent works on the computer keeps both (see mergeAgents).
 *
 * There's one for now; they're kept by id as other synced things are.
 */

export const AGENT_ID = 'main';

interface AgentsState {
  agents: Record<string, Agent>;
  /** Makes the agent, or changes some of its settings. */
  configure: (config: Partial<AgentConfig>) => void;
  /** Forgets it. Its chats are deleted by lib/agent deleteAgent. */
  remove: (id: string) => void;
}

/** Later than `last`, whatever a clock that was set back says. */
const stamp = (last = 0) => Math.max(Date.now(), last + 1);

export const useAgent = create<AgentsState>()(
  persist(
    (set) => ({
      agents: {},
      configure: (config) =>
        set((s) => {
          const old = s.agents[AGENT_ID];
          const now = stamp(old?.configAt);
          const next: Agent = old
            ? { ...old, config: { ...old.config, ...config }, configAt: now }
            : { id: AGENT_ID, createdAt: now, config: config as AgentConfig, configAt: now, state: emptyState(), stateAt: now };
          return { agents: { ...s.agents, [AGENT_ID]: next } };
        }),
      remove: (id) =>
        set((s) => {
          const { [id]: _, ...agents } = s.agents;
          return { agents };
        }),
    }),
    {
      name: 'agent',
      version: 1,
      storage: jsonFileStorage,
      partialize: (s) => ({ agents: s.agents }),
      migrate: (saved, version) => {
        const s = saved as AgentsState;
        if (version >= 1) return s;
        // There used to be a limit of 12 runs a day unless changed; now there's none unless set.
        const agents = Object.entries(s.agents ?? {}).map(([id, a]) => [id, a.config.maxRuns === 12 ? { ...a, config: { ...a.config, maxRuns: 0 }, configAt: a.configAt + 1 } : a]);
        return { ...s, agents: Object.fromEntries(agents) };
      },
    }
  )
);

mirror('agent', useAgent);

export const theAgent = (): Agent | undefined => useAgent.getState().agents[AGENT_ID];

/** Changes what the agent has going on, on the device it lives on. Returning the same state changes nothing. */
export function patchAgent(change: (s: AgentState, a: Agent) => AgentState) {
  const a = theAgent();
  if (!a) return;
  const state = change(a.state, a);
  if (state === a.state) return;
  useAgent.setState((s) => ({ agents: { ...s.agents, [a.id]: { ...a, state, stateAt: stamp(a.stateAt) } } }));
}
