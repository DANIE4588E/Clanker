import { selfDeviceId, useDevices, type PairedDevice } from '@/store/devices';
import type { Conversation } from '@/store/chats';
import { useProjects, type Project } from '@/store/projects';

/**
 * Whose a project is. One without a folder is everyone's: Clanker keeps its files and it syncs. One
 * in a folder the user picked belongs to the computer with that folder, and its chats with it: they
 * don't sync, and other devices use them there (see ./hosted).
 */

/** The computer a folder project is on: this one's id, or a paired one's. Undefined for one that syncs. */
export function projectHost(p: Project | undefined): string | undefined {
  if (!p?.folders) return undefined;
  const self = selfDeviceId();
  if (p.folders[self]) return self;
  const { devices } = useDevices.getState();
  return Object.keys(p.folders).sort().find((id) => p.folders![id] && devices.some((d) => d.id === id));
}

/** The paired computer whose folder project a chat is in; undefined for a chat of this device's own. */
export function chatHost(c: Pick<Conversation, 'projectId'> | undefined): PairedDevice | undefined {
  if (!c?.projectId) return undefined;
  const host = projectHost(useProjects.getState().projects[c.projectId]);
  return host === selfDeviceId() ? undefined : useDevices.getState().devices.find((d) => d.id === host);
}

/** Whether a chat stays out of syncing: temporary, stopped by the user, or in a folder project. */
export function staysHere(c: Conversation): boolean {
  return c.memory === false || !!c.sync?.off || (!!c.projectId && !!projectHost(useProjects.getState().projects[c.projectId]));
}
