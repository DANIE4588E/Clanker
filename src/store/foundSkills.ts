import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { mirror } from '@/lib/mirror';
import { jsonFileStorage } from '@/lib/storage';

/**
 * A skill installed on this computer for another agent (Claude Code, Codex, DeepSeek Harness, ...),
 * found in the folder that agent reads. It's used from where it is: Clanker never changes it.
 */
export interface FoundSkill {
  name: string;
  description: string;
  /** Its folder, as a file:// URI. */
  dir: string;
  /** The skills folder it's in, as shown to the user: "~/.agents/skills". */
  where: string;
  /** Its SKILL.md asks that models only use it when the user names it. */
  manual?: true;
  /** Whether it's offered until the user says otherwise. */
  on: boolean;
}

interface FoundSkillsState {
  /** Whether skills from other agents are used at all. */
  enabled: boolean;
  /** The user's own switches, by skill name. */
  choices: Record<string, boolean>;
  /** Those in the home folder, for every chat. Looked up again rather than saved. */
  user: FoundSkill[];
  /** Those in project folders, for the chats of each, by folder. */
  projects: Record<string, FoundSkill[]>;
  setEnabled: (enabled: boolean) => void;
  choose: (name: string, on: boolean) => void;
}

/** This computer's alone: another device has other agents, and none of these folders. */
export const useFoundSkills = create<FoundSkillsState>()(
  persist(
    (set, get) => ({
      enabled: true,
      choices: {},
      user: [],
      projects: {},
      setEnabled: (enabled) => set({ enabled }),
      choose: (name, on) => set({ choices: { ...get().choices, [name]: on } }),
    }),
    { name: 'foundSkills', storage: jsonFileStorage, partialize: (s) => ({ enabled: s.enabled, choices: s.choices }) }
  )
);

mirror('foundSkills', useFoundSkills);

export const foundSkillOn = (skill: FoundSkill, choices: Record<string, boolean>) => choices[skill.name] ?? skill.on;

/**
 * The found skills a chat may use: those of its project's folder, then those in the home folder.
 * The first of a name is the one used, and none when Clanker has its own of that name (`own`).
 */
export function foundSkillsIn(folder: string | undefined, own: Record<string, unknown>, state = useFoundSkills.getState()): FoundSkill[] {
  if (!state.enabled) return [];
  const byName = new Map<string, FoundSkill>();
  for (const skill of [...((folder && state.projects[folder]) || []), ...state.user]) {
    if (!Object.hasOwn(own, skill.name) && !byName.has(skill.name)) byName.set(skill.name, skill);
  }
  return [...byName.values()].filter((s) => foundSkillOn(s, state.choices)).sort((a, b) => a.name.localeCompare(b.name));
}
