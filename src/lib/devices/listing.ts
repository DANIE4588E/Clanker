import { useMemo } from 'react';
import { messageCount, type Conversation } from '@/store/chats';
import { selfDeviceId, useDevices, type PairedDevice } from '@/store/devices';
import { useProjects } from '@/store/projects';
import { projectHost } from './owner';
import { isOnline, useReach } from './reach';

/** How lists show the chats and projects that live on other devices (folder projects, see ./owner). */

/** The paired computer a project is on, when it isn't this one's or everyone's. */
export function hostOfProject(projectId: string | null | undefined): PairedDevice | undefined {
  const host = projectId ? projectHost(useProjects.getState().projects[projectId]) : undefined;
  return host && host !== selfDeviceId() ? useDevices.getState().devices.find((d) => d.id === host) : undefined;
}

/** The computer a project is on while it can't be reached: then it can be read here, but not changed. */
export function awayHost(projectId: string | null | undefined): PairedDevice | undefined {
  const host = hostOfProject(projectId);
  return host && !isOnline(host.id) ? host : undefined;
}

export type Places = {
  hostOf: typeof hostOfProject;
  awayOf: typeof awayHost;
  /** Whether a chat belongs in the lists: it has messages, or it's on a computer that can show them now. */
  listed: (c: Conversation) => boolean;
};

/** The functions above, new each time what they say may have changed. */
export function usePlaces(): Places {
  const reach = useReach();
  const devices = useDevices((s) => s.devices);
  const projects = useProjects((s) => s.projects);
  return useMemo(
    () => ({
      hostOf: (id) => hostOfProject(id),
      awayOf: (id) => awayHost(id),
      listed: (c) => messageCount(c) > 0 || (c.snapshot === 0 && !awayHost(c.projectId)),
    }),
    // They read these stores themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reach, devices, projects]
  );
}
