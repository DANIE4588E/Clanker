import { create } from 'zustand';
import { clampTeamSize, DEFAULT_TEAM_SIZE } from '@/lib/swarm/core';

/**
 * The /megaswarm setup sheet's state. Sending "/megaswarm <goal>" opens it here; the sheet reads
 * it and calls startSwarm from lib/chat when launched. Kept outside the component so lib/chat can
 * open it without importing UI.
 */

type SwarmSetupState = {
  open: boolean;
  conversationId: string | null;
  goal: string;
  teamSize: number;
  verify: boolean;
  /** Reasoning effort level picked for this run; null follows the model's own setting. */
  effort: string | null;
  setGoal: (goal: string) => void;
  setTeamSize: (n: number) => void;
  setVerify: (on: boolean) => void;
  setEffort: (level: string | null) => void;
  close: () => void;
};

export const useSwarmSetup = create<SwarmSetupState>()((set) => ({
  open: false,
  conversationId: null,
  goal: '',
  teamSize: DEFAULT_TEAM_SIZE,
  verify: true,
  effort: null,
  setGoal: (goal) => set({ goal }),
  setTeamSize: (n) => set({ teamSize: clampTeamSize(n) }),
  setVerify: (verify) => set({ verify }),
  setEffort: (effort) => set({ effort }),
  close: () => set({ open: false }),
}));

/** Opens the setup sheet for `conversationId`, prefilled with `goal`. */
export function showSwarmSetup(conversationId: string, goal: string) {
  useSwarmSetup.setState((s) => ({ open: true, conversationId, goal, teamSize: s.teamSize, verify: s.verify, effort: null }));
}
