import { create } from 'zustand';
import { clampTeamSize, DEFAULT_TEAM_SIZE, type SwarmRole, type SwarmRoleModel, type SwarmRoles } from '@/lib/swarm/core';

/**
 * The /megaswarm setup sheet's state. Sending "/megaswarm <goal>" opens it here; the sheet reads
 * it and calls startSwarm from lib/chat when launched. Kept outside the component so lib/chat can
 * open it without importing UI. The per-role models arrive with `showSwarmSetup`, resolved from
 * settings and the chat's own model by lib/chat, so this store stays free of other stores.
 */

type SwarmSetupState = {
  open: boolean;
  conversationId: string | null;
  goal: string;
  teamSize: number;
  verify: boolean;
  /** Model and reasoning level per role; null until the command opens the sheet. */
  roles: SwarmRoles | null;
  setGoal: (goal: string) => void;
  setTeamSize: (n: number) => void;
  setVerify: (on: boolean) => void;
  /** Change the model a role runs on, keeping its reasoning level. */
  setRoleModel: (role: SwarmRole, model: { endpointId: string; model: string }) => void;
  /** Change the reasoning level a role runs at; null keeps the model's own setting. */
  setRoleEffort: (role: SwarmRole, level: string | null) => void;
  close: () => void;
};

export const useSwarmSetup = create<SwarmSetupState>()((set) => ({
  open: false,
  conversationId: null,
  goal: '',
  teamSize: DEFAULT_TEAM_SIZE,
  verify: true,
  roles: null,
  setGoal: (goal) => set({ goal }),
  setTeamSize: (n) => set({ teamSize: clampTeamSize(n) }),
  setVerify: (verify) => set({ verify }),
  setRoleModel: (role, model) =>
    set((s) => ({ roles: s.roles ? { ...s.roles, [role]: { ...s.roles[role], ...model } } : s.roles })),
  setRoleEffort: (role, level) =>
    set((s) => ({ roles: s.roles ? { ...s.roles, [role]: { ...s.roles[role], effort: level } } : s.roles })),
  close: () => set({ open: false }),
}));

/** The picked model for a role, or null before the sheet has been opened. */
export function setupRole(roles: SwarmRoles | null, role: SwarmRole): SwarmRoleModel | null {
  return roles?.[role] ?? null;
}

/** Opens the setup sheet for `conversationId`, prefilled with `goal` and the roles from settings. */
export function showSwarmSetup(conversationId: string, goal: string, roles: SwarmRoles) {
  useSwarmSetup.setState((s) => ({ open: true, conversationId, goal, roles, teamSize: s.teamSize, verify: s.verify }));
}
