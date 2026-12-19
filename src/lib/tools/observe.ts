import { useChats } from '@/store/chats';
import { workspaceFor } from '../projects';
import type { Workspace } from '../workspace';

/**
 * The read-before-write policy. Each chat remembers the version (mtime:size) of every workspace
 * file the model has read or written. write_file won't overwrite, and edit_file won't edit, a file
 * the model hasn't seen, or one that changed since it last did. Chats in a project share a
 * workspace but not what they've seen, so a file another chat changed must be read again.
 *
 * Who has seen what is kept per observer: the chat's own model (the observer is the chat's id), or
 * one of its subagents ("<chat id>#<agent id>", see lib/subagents), which keeps its own in memory
 * for as long as it runs, so subagents working side by side don't overwrite each other's changes.
 */

/** The observer for the chat's model, or for one of its subagents. */
export const observerFor = (conversationId: string, agentId?: string) => (agentId ? `${conversationId}#${agentId}` : conversationId);

const agentSeen = new Map<string, Record<string, string | null>>();

function parse(observer: string) {
  const at = observer.indexOf('#');
  return at < 0 ? { conversationId: observer, agent: false } : { conversationId: observer.slice(0, at), agent: true };
}

/** The version of `key` (a workspace path, or a device path) the observer last saw. */
export function seenBy(observer: string, rel: string) {
  const { conversationId, agent } = parse(observer);
  if (agent) return agentSeen.get(observer)?.[rel];
  return useChats.getState().conversations[conversationId]?.observed?.[rel];
}

/** Records versions the observer has seen, by key (null: forgotten). */
export function record(observer: string, entries: Record<string, string | null>) {
  const { conversationId, agent } = parse(observer);
  if (!agent) return useChats.getState().observe(conversationId, entries);
  agentSeen.set(observer, { ...agentSeen.get(observer), ...entries });
}

/** Forgets what a subagent has seen, once it's done. */
export function forgetAgent(observer: string) {
  agentSeen.delete(observer);
}

export function signature(ws: Workspace, path: string) {
  const file = ws.fileAt(path);
  return file.exists ? `${file.modificationTime ?? 0}:${file.size}` : null;
}

/** Records the current versions of `paths` as seen by the observer (a chat's model, or a subagent). */
export function markObserved(observer: string, paths: string[]) {
  if (!paths.length) return;
  const ws = workspaceFor(parse(observer).conversationId);
  const entries: Record<string, string | null> = {};
  for (const path of paths) {
    const rel = ws.normalizePath(path);
    entries[rel] = signature(ws, rel);
  }
  record(observer, entries);
}

export function forgetObserved(observer: string, paths: string[]) {
  if (!paths.length) return;
  const ws = workspaceFor(parse(observer).conversationId);
  record(observer, Object.fromEntries(paths.map((p) => [ws.normalizePath(p), null])));
}

/** Whether the model has seen the file as it is now. */
export function isObserved(observer: string, path: string) {
  const ws = workspaceFor(parse(observer).conversationId);
  const rel = ws.normalizePath(path);
  const seen = seenBy(observer, rel);
  return !!seen && seen === signature(ws, rel);
}

/** Throws unless the model may change `path`: it doesn't exist yet, or the model has seen it as it is now. */
export function requireObserved(observer: string, path: string, action: 'overwrite' | 'edit') {
  const ws = workspaceFor(parse(observer).conversationId);
  const rel = ws.normalizePath(path);
  const current = signature(ws, rel);
  if (!current) return;
  const seen = seenBy(observer, rel);
  if (!seen) {
    throw new Error(
      `${rel} already exists and you haven't read it in this chat. Read it with read_file before you ${action} it, so nothing is lost by accident.`
    );
  }
  if (seen !== current) {
    throw new Error(
      `${rel} changed since you last read it (a script, the shell, another chat, another agent or the user modified it). Read it again before you ${action} it.`
    );
  }
}

// A shell diff includes concurrent edits, job_output can replay stale results, and
// move_path propagates only known sources itself. None of those prove a read.
export function observeWrites(observer: string, tool: string, files?: string[]) {
  if (files?.length && ['write_file', 'edit_file', 'run_python', 'run_javascript'].includes(tool)) {
    markObserved(observer, files);
  }
}
