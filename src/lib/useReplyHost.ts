import { useEffect, useMemo, useState } from 'react';
import { useChats } from '@/store/chats';
import { useUI } from '@/store/ui';
import { bringFile, bringPage, hostFiles, type HostFile } from './devices/replyFiles';
import { useReach } from './devices/reach';
import { runOf } from './devices/runs';
import { hostWorkspace, type Workspace } from './workspace';

/** The other device that the chat on screen runs on, whose files its replies name. */
export type ReplyHost = {
  /** The chat's id. */
  id: string;
  name: string;
  online: boolean;
  /** The copies of its files kept here. */
  copies: Workspace;
};

/** Null for a chat that runs here. The replies on screen always belong to the current chat (see useWorkspace). */
export function useReplyHost(): ReplyHost | null {
  const id = useUI((s) => s.currentId);
  const host = useChats((s) => (id ? runOf(s.conversations[id])?.id : undefined));
  const name = useChats((s) => (id ? runOf(s.conversations[id])?.name : undefined));
  const online = useReach((s) => !!host && !!s[host]?.online);
  return useMemo(() => (id && host ? { id, name: name ?? 'the other device', online, copies: hostWorkspace(id) } : null), [id, host, name, online]);
}

// As last heard, so a reply that remounts (the chat list recycles rows) shows its files at once.
const known = new Map<string, HostFile | null>();

/** What the other device has at each path; undefined until it's said. Asked again when it's back in reach. */
export function useHostFiles(host: ReplyHost | null, paths: string[]): (path: string) => HostFile | null | undefined {
  const [, heard] = useState(0);
  const id = host?.id;
  const online = host?.online;
  const asked = paths.join('\n');
  useEffect(() => {
    if (!id || !asked) return;
    let gone = false;
    const list = asked.split('\n');
    hostFiles(id, list).then(
      (files) => {
        files.forEach((f, i) => {
          // While it's away only the copies here are known of, so what it said before stands.
          if (f || online) known.set(`${id}\n${list[i]}`, f);
        });
        if (!gone) heard((n) => n + 1);
      },
      () => {}
    );
    return () => {
      gone = true;
    };
  }, [id, asked, online]);
  return (path) => known.get(`${id}\n${path}`);
}

const hasFile = (ws: Workspace, path: string) => {
  try {
    return ws.fileAt(path).exists;
  } catch {
    return false;
  }
};

/** Where a file a reply names can be opened from: the workspace here, or else a copy, brought from the device the chat runs on. */
export async function reachFile(ws: Workspace | null, host: ReplyHost | null, path: string): Promise<{ ws: Workspace; path: string }> {
  if (host && !(ws && hasFile(ws, path))) {
    const bring = /\.html?$/i.test(path) ? bringPage : bringFile;
    return { ws: host.copies, path: await bring(host.id, path) };
  }
  if (!ws) throw new Error('This chat has no workspace.');
  return { ws, path };
}
