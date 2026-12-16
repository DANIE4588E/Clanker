import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { PROJECT_ACTIONS, tellOwner } from '@/lib/devices/passing';
import { mirror } from '@/lib/mirror';
import { jsonFileStorage, uid } from '@/lib/storage';

/**
 * How a project's chats share memory. "default": they use and save the same memories as every
 * other chat. "project": they only see the project's own memories, which outside chats can't see,
 * and they can only look up other chats in the project.
 */
export type ProjectMemory = 'default' | 'project';

/** A group of chats that share a workspace, sources, instructions and (optionally) memory. */
export interface Project {
  id: string;
  name: string;
  /** Custom instructions added to the system prompt of every chat in the project. */
  instructions: string;
  memory: ProjectMemory;
  /** When it was pinned to the sidebar; unset when it isn't. */
  pinnedAt?: number;
  /**
   * The folder the user picked for the project, where its chats' tools read, write and run commands,
   * by the id of the computer it's on. Such a project stays on that computer, and other devices use
   * it there (see lib/devices/owner). Without one, Clanker keeps the files and the project syncs.
   */
  folders?: Record<string, string>;
  createdAt: number;
  updatedAt: number;
}

export const MAX_INSTRUCTIONS_CHARS = 8000;

interface ProjectsState {
  projects: Record<string, Project>;
  create: (name: string, memory?: ProjectMemory, folder?: { device: string; path: string }) => string;
  update: (id: string, patch: Partial<Pick<Project, 'name' | 'instructions' | 'memory'>>) => void;
  setPinned: (id: string, pinned: boolean) => void;
  /** Sets (or with null, forgets) the project's folder on the computer `device`. */
  setFolder: (id: string, device: string, path: string | null) => void;
  /** Forgets the project; lib/projects deleteProject also clears its chats, files and memories. */
  remove: (id: string) => void;
}

export const useProjects = create<ProjectsState>()(
  persist(
    (set, get) => {
      const patch = (id: string, fn: (p: Project) => Partial<Project>) =>
        set((s) => {
          const p = s.projects[id];
          return p ? { projects: { ...s.projects, [id]: { ...p, ...fn(p) } } } : s;
        });

      return {
        projects: {},
        create: (name, memory = 'default', folder) => {
          const id = uid();
          const now = Date.now();
          const folders = folder ? { folders: { [folder.device]: folder.path } } : {};
          set((s) => ({
            projects: { ...s.projects, [id]: { id, name, instructions: '', memory, ...folders, createdAt: now, updatedAt: now } },
          }));
          return id;
        },
        update: (id, changes) => patch(id, () => ({ ...changes, updatedAt: Date.now() })),
        setPinned: (id, pinned) => patch(id, () => ({ pinnedAt: pinned ? Date.now() : undefined })),
        setFolder: (id, device, path) =>
          patch(id, (p) => {
            const { [device]: _, ...others } = p.folders ?? {};
            return { folders: path ? { ...others, [device]: path } : others, updatedAt: Date.now() };
          }),
        remove: (id) => {
          if (!get().projects[id]) return;
          set((s) => {
            const { [id]: _, ...rest } = s.projects;
            return { projects: rest };
          });
        },
      };
    },
    { name: 'projects', storage: jsonFileStorage, partialize: (s) => ({ projects: s.projects }) }
  )
);

tellOwner('project', useProjects.getState(), PROJECT_ACTIONS);
mirror('projects', useProjects);
