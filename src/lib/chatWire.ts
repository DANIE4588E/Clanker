import type { Conversation } from '@/store/chats';
import { callSync, currentCaller, handle, isEngine } from '@/platform/link';
import { summarize, waitingOn, type ChatSummary } from './chatIndex';
import { onClientGone, revision, sendChanges, type Wire } from './mirror';
import { diff, patched, type Path, type Step } from './patch';
import { forgetMirrored, isStub, listedFields, mirrorEntry, pickHeavy, stubLoaded, stubSummary } from './storage';

/**
 * How the chats go to the web version (see lib/mirror): as the chat list keeps them, without what's
 * in their own files. There a chat is a stub like one not read from disk yet (lib/storage), and the
 * first use of its messages fetches them from the desktop app's page instead. From then on its
 * messages are kept current too, so a page only ever hears the details of the chats it opened.
 *
 * In a step's path, a chat is `['conversations', id]`: `e` its listed fields, `s` the list's
 * summary of it, `h` the rest.
 */

type Chats = { conversations: Record<string, Conversation> };
type Listed = { e: Record<string, unknown>; s: ChatSummary };

const unread = (c: Conversation) => isStub(c) && !stubLoaded(c);

export function chatWire(heavy: readonly string[], isWorking: (c: Conversation) => boolean): Wire {
  const heavySet = new Set(heavy);
  /** The pages that have each chat's messages. */
  const opened = new Map<string, Set<string>>();
  /** In the web version: how new the messages it fetched are, by chat; changes up to then are in them. */
  const fetched = new Map<string, number>();

  // Whether it's working is settled here: a reply cut off when the app closed only looks like it.
  const summaryOf = (c: Conversation): ChatSummary => {
    const { w: _, r: __, q, ...s } = unread(c) ? (stubSummary<ChatSummary>(c) ?? { n: 0 }) : summarize(c.messages);
    return isWorking(c) ? { ...s, w: 1, ...(q ? { q } : {}) } : s;
  };
  const listed = (c: Conversation): Listed => ({ e: listedFields(c, heavySet), s: summaryOf(c) });

  const stub = (id: string, { e, s }: Listed) =>
    mirrorEntry('chats', id, e, s, () => {
      const r = callSync('chats.read', [id], true) as { rev: number; h: Record<string, unknown> };
      fetched.set(id, r.rev);
      return r.h;
    }) as unknown as Conversation;

  if (isEngine()) {
    handle('chats.read', (id: string) => {
      // What has changed goes out first, so that every later change is one this doesn't have yet.
      sendChanges();
      const c = chats().conversations[id];
      if (!c) return { rev: revision(), h: { messages: [] } };
      let pages = opened.get(id);
      if (!pages) opened.set(id, (pages = new Set()));
      pages.add(currentCaller());
      return { rev: revision(), h: pickHeavy(c, heavy) };
    });
    onClientGone((client) => {
      for (const [id, pages] of opened) if (pages.delete(client) && !pages.size) opened.delete(id);
    });
  }
  let chats: () => Chats = () => ({ conversations: {} });

  function chatSteps(id: string, from: Conversation, to: Conversation, out: Step[]) {
    const at: Path = ['conversations', id];
    diff(listedFields(from, heavySet), listedFields(to, heavySet), [...at, 'e'], out);
    if (unread(to)) return;
    const before = unread(from) ? undefined : from.messages;
    const after = to.messages;
    const last = after[after.length - 1];
    // Summing up a chat takes a moment, and little the list shows of it changes as a reply streams:
    // only whether it's waiting on the user (questions or a plan to approve).
    const streaming =
      last?.status === 'streaming' &&
      before?.length === after.length &&
      before[before.length - 1]?.status === 'streaming' &&
      waitingOn(before) === waitingOn(after);
    if (before !== after && !streaming) out.push([[...at, 's'], 's', summaryOf(to)]);
    if (!opened.has(id)) return;
    const a = pickHeavy(from, heavy);
    const b = pickHeavy(to, heavy);
    for (const field of heavy) diff(a[field], b[field], [...at, 'h', field], out);
  }

  return {
    attach: (store) => void (chats = store.getState),
    full: (state: Chats) => ({
      conversations: Object.fromEntries(Object.entries(state.conversations).map(([id, c]) => [id, listed(c)])),
    }),
    steps(from: Chats, to: Chats) {
      const out: Step[] = [];
      const a = from.conversations;
      const b = to.conversations;
      if (a === b) return out;
      for (const id of Object.keys(a)) if (!b[id]) out.push([['conversations', id], 'd']);
      for (const id of Object.keys(b)) {
        if (a[id] === b[id]) continue;
        if (a[id]) chatSteps(id, a[id], b[id], out);
        else out.push([['conversations', id], 's', listed(b[id])]);
      }
      return out;
    },
    open(state: Chats, full: { conversations: Record<string, Listed> }) {
      forgetMirrored('chats');
      fetched.clear();
      return { ...state, conversations: Object.fromEntries(Object.entries(full.conversations).map(([id, c]) => [id, stub(id, c)])) };
    },
    apply(state: Chats, steps: Step[], rev: number) {
      const conversations = { ...state.conversations };
      const byChat = new Map<string, Step[]>();
      for (const step of steps) {
        const id = String(step[0][1]);
        if (step[0].length === 2) {
          forgetMirrored('chats', id);
          fetched.delete(id);
          if (step[1] === 's') conversations[id] = stub(id, step[2] as Listed);
          else delete conversations[id];
        } else byChat.set(id, [...(byChat.get(id) ?? []), step]);
      }
      for (const [id, own] of byChat) {
        const c = conversations[id];
        if (!c) continue;
        const of = (part: string) => own.filter((s) => s[0][2] === part).map((s) => [s[0].slice(3), ...s.slice(1)] as Step);
        const e = patched(listedFields(c, heavySet), of('e'));
        const s = patched(stubSummary<ChatSummary>(c) ?? { n: 0 }, of('s'));
        const details = !unread(c) && rev > (fetched.get(id) ?? -1) ? of('h') : [];
        if (details.length) conversations[id] = { ...e, ...patched(pickHeavy(c, heavy), details) } as unknown as Conversation;
        else if (isStub(c)) conversations[id] = stub(id, { e, s });
        else conversations[id] = { ...e, ...pickHeavy(c, heavy) } as unknown as Conversation;
      }
      return { ...state, conversations };
    },
  };
}
