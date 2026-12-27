import { useChats } from '@/store/chats';
import { workspaceFor } from './projects';
import type { ReadGrant } from './providers/types';
import { absolutePath, Workspace } from './workspace';

/**
 * Other chats' files and folders a chat may read: the ones its user mentioned ("@Trip ideas/plans/",
 * "@library/Trip ideas/map.pdf"), which the model is told to open by their place on this device.
 * Only tools that read (read_file, list_files, search_files) open them; every other tool keeps to the
 * chat's own workspace, so they can't be changed from here.
 */

/** What the chat's messages have let it read. */
export function grantsOf(conversationId: string): ReadGrant[] {
  const c = useChats.getState().conversations[conversationId];
  if (!c) return [];
  const out: ReadGrant[] = [];
  for (const m of c.messages) {
    if (m.role !== 'user') continue;
    for (const p of m.content) if (p.type === 'text' && p.grants) out.push(...p.grants);
  }
  return out;
}

/** The chats its messages named that a project with its own memory would keep from it. */
export function chatsNamedIn(conversationId: string): string[] {
  const messages = useChats.getState().conversations[conversationId]?.messages ?? [];
  return messages.flatMap((m) => (m.role === 'user' ? m.content.flatMap((p) => (p.type === 'text' ? (p.chats ?? []) : [])) : []));
}

/** An absolute path cut into its names ("..", "." worked out), or null for a relative one. */
function partsOf(input: string): { parts: string[]; windows: boolean } | null {
  let p = input.trim().replace(/\\/g, '/');
  if (p.startsWith('file://')) p = decodeURIComponent(p.slice(7));
  if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1);
  const windows = /^[A-Za-z]:\//.test(p);
  if (!windows && !p.startsWith('/')) return null;
  const parts: string[] = [];
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return { parts, windows };
}

export type GrantedPlace = {
  ws: Workspace;
  /** The path in `ws`. */
  path: string;
  /** A path in `ws` as the model is to write it: where it is on this device. */
  shown: (path: string) => string;
};

/**
 * Another chat's file or folder at `input`, an absolute path the model was given, when the chat
 * may read it: the file mentioned, or anything in the folder mentioned. Null for anything else.
 * `more` are grants from outside the chat's messages (its side chat's).
 */
export function grantedAt(conversationId: string, input: unknown, more: ReadGrant[] = []): GrantedPlace | null {
  if (typeof input !== 'string') return null;
  const asked = partsOf(input);
  if (!asked) return null;
  const own = workspaceFor(conversationId).key;
  for (const g of [...grantsOf(conversationId), ...more]) {
    if (g.workspace === own) continue;
    let root: ReturnType<typeof partsOf>;
    try {
      root = partsOf(absolutePath(g.workspace, g.path));
    } catch {
      continue;
    }
    if (!root || asked.parts.length < root.parts.length) continue;
    if (!g.folder && asked.parts.length !== root.parts.length) continue;
    const same = (a: string, b: string) => (root.windows ? a.toLowerCase() === b.toLowerCase() : a === b);
    if (!root.parts.every((name, i) => same(name, asked.parts[i]))) continue;
    const path = [...g.path.split('/').filter(Boolean), ...asked.parts.slice(root.parts.length)].join('/');
    const ws = new Workspace(g.workspace);
    return { ws, path, shown: (p) => absolutePath(g.workspace, p) };
  }
  return null;
}
