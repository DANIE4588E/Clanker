import type { ContentPart } from '@/lib/providers';

/**
 * The subagent rows a chat shows, worked out without re-reading the whole chat.
 *
 * A reply's spawn_agent calls are built from its own parts, and a message is replaced (never
 * changed) when its reply grows, so one message's rows only need building when that message object
 * is new. Walked from scratch instead, one streamed token — the store writes a new messages array
 * with every flush — rebuilds the agent tree of every reply in the chat.
 */

/** A chat message, as far as its agent rows care. */
export type AgentSource = { id: string; role: string; content: ContentPart[] };

/** One reply's agent rows: its nodes, and the number of the reply that started them. */
export type AgentGroup<N> = { messageId: string; index: number; nodes: N[] };

/** What one message's parts hold: its spawn_agent calls, with their own subagents under them. */
export type TreeOf<N> = (message: AgentSource) => N[];

/**
 * What a chat's groups have remembered between calls: each message's rows as they were built, and
 * the list handed out last. Make one per viewer (see `createAgentCache`) and keep it as long as
 * that viewer is on screen.
 */
export type AgentCache<N> = {
  trees: WeakMap<AgentSource, N[]>;
  last: AgentGroup<N>[] | undefined;
};

export function createAgentCache<N>(): AgentCache<N> {
  return { trees: new WeakMap(), last: undefined };
}

/**
 * Every reply's agent rows, newest reply first — `index` counts the chat's assistant replies, so a
 * group says which reply started it ("Reply 3").
 *
 * Only messages not seen before are handed to `treeOf`, and the previous list is returned whole
 * when no group changed: a caller that selects through this (a store subscriber) then sees the same
 * object for a token that changed nothing about the agents, and doesn't re-render.
 */
export function buildAgentGroups<N>(messages: readonly AgentSource[], treeOf: TreeOf<N>, cache: AgentCache<N>): AgentGroup<N>[] {
  const groups: AgentGroup<N>[] = [];
  let index = 0;
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    index++;
    let nodes = cache.trees.get(m);
    if (!nodes) cache.trees.set(m, (nodes = treeOf(m)));
    if (nodes.length) groups.push({ messageId: m.id, index, nodes });
  }
  groups.reverse();
  const previous = cache.last;
  if (previous && sameGroups(previous, groups)) return previous;
  cache.last = groups;
  return groups;
}

/** Two group lists that would draw the same: same replies, same numbering, the same node arrays. */
function sameGroups<N>(a: AgentGroup<N>[], b: AgentGroup<N>[]) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].messageId !== b[i].messageId || a[i].index !== b[i].index || a[i].nodes !== b[i].nodes) return false;
  }
  return true;
}
