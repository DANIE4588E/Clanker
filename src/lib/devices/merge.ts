import type { CompressionBlock, ContextNote, Conversation, Fork, Message } from '@/store/chats';

/**
 * Joins two copies of a chat that went on separately on two devices, losing nothing said in either.
 *
 * A chat is a tree: each message follows another, and where the user edited a prompt or had a reply
 * written again, several follow the same one. `messages` is the path on screen, and `forks` holds
 * the rest (see Fork in store/chats). Message ids never change, so joining is putting both copies'
 * messages in one tree:
 * - Only one copy went on: its messages are added at the end.
 * - Both did, with different prompts: versions of that prompt, as if one had been edited into the other.
 * - Both did, with the same prompt: one prompt with two versions of the reply, as if regenerated.
 *
 * The result doesn't depend on which copy is which, and joining it again with either changes
 * nothing, so any number of devices settle on the same chat. Pure: no stores, no I/O.
 */
export function mergeChats(a: Conversation, b: Conversation, newer: 'a' | 'b'): Conversation {
  const [top, under] = newer === 'a' ? [a, b] : [b, a];
  const tree = new Tree();
  tree.add(a);
  tree.add(b);
  const linear = (top.backendId ?? 'local') !== 'local';
  if (!linear) tree.tidy();
  const { messages, forks } = linear ? { messages: tree.byTime(), forks: {} } : tree.shown();

  const notes = tree.keepNotes({ ...under.notes, ...top.notes });
  const compressions = tree.joinBlocks(top.compressions ?? [], under.compressions ?? []);
  // A title someone (or a model) wrote beats the placeholder, however old.
  const named = !top.titled && under.titled ? under : top;
  const { notes: _n, compressions: _c, forks: _f, ...rest } = top;
  return {
    ...rest,
    title: named.title,
    titled: named.titled,
    createdAt: Math.min(a.createdAt, b.createdAt),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
    // What the first request of the chat sent, which its prompt cache depends on.
    ...pick('memoryBase', top, under),
    ...pick('skillBase', top, under),
    messages,
    ...(Object.keys(forks).length ? { forks } : {}),
    ...(Object.keys(notes).length ? { notes } : {}),
    ...(compressions.length ? { compressions } : {}),
  };
}

function pick<K extends 'memoryBase' | 'skillBase'>(key: K, top: Conversation, under: Conversation) {
  const value = top[key] ?? under[key];
  return value ? { [key]: value } : {};
}

const ROOT = '';

type Node = { id: string; parent: string; message: Message; children: string[] };

class Tree {
  private nodes = new Map<string, Node>();
  private roots: string[] = [];
  /** Messages that gave way to one saying the same, and which. */
  private became = new Map<string, string>();

  private childrenOf(id: string) {
    return id === ROOT ? this.roots : this.nodes.get(id)!.children;
  }

  add(c: Conversation) {
    const visited = new Set<string>();
    const runs: { parent: string; run: Message[] }[] = [{ parent: ROOT, run: c.messages }];
    for (let next = runs.pop(); next; next = runs.pop()) {
      let { parent } = next;
      for (const { fork, ...message } of next.run) {
        if (fork && !visited.has(fork)) {
          visited.add(fork);
          for (const version of c.forks?.[fork]?.versions ?? []) if (version.length) runs.push({ parent, run: version });
        }
        const node = this.nodes.get(message.id);
        if (node) node.message = better(node.message, message);
        else {
          this.nodes.set(message.id, { id: message.id, parent, message, children: [] });
          this.childrenOf(parent).push(message.id);
        }
        parent = message.id;
      }
    }
  }

  /**
   * Every message in one line, for a chat whose backend keeps a single session: in the order they
   * were written, but never ahead of the one they follow (devices' clocks differ).
   */
  byTime(): Message[] {
    const line: { message: Message; at: number; depth: number }[] = [];
    let level = this.roots.map((id) => ({ id, after: 0 }));
    for (let depth = 0; level.length; depth++) {
      level = level.flatMap(({ id, after }) => {
        const { message, children } = this.nodes.get(id)!;
        const at = Math.max(after, message.createdAt);
        line.push({ message, at, depth });
        return children.map((child) => ({ id: child, after: at }));
      });
    }
    return line.sort((x, y) => x.at - y.at || x.depth - y.depth || earlier(x.message, y.message)).map((l) => l.message);
  }

  /** Joins prompts that say the same, and drops replies that failed where another didn't. */
  tidy() {
    const todo = [ROOT];
    for (let parent = todo.pop(); parent !== undefined; parent = todo.pop()) {
      const children = this.childrenOf(parent);
      children.sort((x, y) => earlier(this.nodes.get(x)!.message, this.nodes.get(y)!.message));
      const prompts = new Map<string, Node>();
      for (const id of [...children]) {
        const node = this.nodes.get(id)!;
        if (node.message.role !== 'user') continue;
        const said = promptKey(node.message);
        const first = prompts.get(said);
        if (!first) prompts.set(said, node);
        else this.fold(node, first);
      }
      const replies = children.map((id) => this.nodes.get(id)!).filter((n) => n.message.role === 'assistant');
      const failed = replies.filter((n) => !n.children.length && isFailed(n.message));
      // The last one stays when there's nothing better, to say what went wrong.
      for (const n of failed.length === children.length ? failed.slice(0, -1) : failed) this.drop(n);
      todo.push(...this.childrenOf(parent));
    }
  }

  private drop(node: Node) {
    const siblings = this.childrenOf(node.parent);
    siblings.splice(siblings.indexOf(node.id), 1);
    this.nodes.delete(node.id);
  }

  /** Puts what follows `node` after `into`, which says the same. */
  private fold(node: Node, into: Node) {
    for (const id of node.children) this.nodes.get(id)!.parent = into.id;
    into.children.push(...node.children);
    this.became.set(node.id, into.id);
    this.drop(node);
  }

  /** The tree as a chat keeps it, showing the version with the newest message at each fork. */
  shown(): { messages: Message[]; forks: Record<string, Fork> } {
    const newest = this.newest();
    const forks: Record<string, Fork> = {};
    const hidden: { start: string; into: Message[] }[] = [];
    const messages: Message[] = [];
    const follow = (from: string[], into: Message[]) => {
      for (let children = from; children.length; ) {
        const shown = children.reduce((x, y) => (newest.get(y)! > newest.get(x)! ? y : x));
        const key = children.length > 1 && forkAfter(this.nodes.get(shown)!.parent);
        if (key) {
          forks[key] = { current: children.indexOf(shown), versions: children.map(() => []) };
          children.forEach((id, i) => id !== shown && hidden.push({ start: id, into: forks[key].versions[i] }));
        }
        const node = this.nodes.get(shown)!;
        into.push(key ? { ...node.message, fork: key } : node.message);
        children = node.children;
      }
    };
    follow(this.roots, messages);
    for (let h = hidden.pop(); h; h = hidden.pop()) {
      const node = this.nodes.get(h.start)!;
      h.into.push({ ...node.message, fork: forkAfter(node.parent) });
      follow(node.children, h.into);
    }
    return { messages, forks };
  }

  /** When the last message of each version was written, by the version's first. */
  private newest() {
    const at = new Map<string, number>();
    const order: Node[] = this.roots.map((id) => this.nodes.get(id)!);
    for (let i = 0; i < order.length; i++) order.push(...order[i].children.map((id) => this.nodes.get(id)!));
    for (const n of order.reverse()) at.set(n.id, Math.max(n.message.createdAt, ...n.children.map((id) => at.get(id)!)));
    return at;
  }

  // ---- What's kept by message: keys are a message id, or one and ":" and a part of it (lib/context) ----

  private rekey(key: string): string | undefined {
    const colon = key.indexOf(':');
    const id = colon < 0 ? key : key.slice(0, colon);
    const now = this.became.get(id) ?? id;
    return this.nodes.has(now) ? now + key.slice(id.length) : undefined;
  }

  /** A block, and those it absorbed, with the reply it was made during as that is kept now. */
  private rereply(b: CompressionBlock): CompressionBlock {
    return {
      ...b,
      ...(b.reply ? { reply: this.rekey(b.reply) ?? b.reply } : {}),
      ...(b.children ? { children: b.children.map((c) => this.rereply(c)) } : {}),
    };
  }

  keepNotes(notes: Record<string, ContextNote>) {
    const kept: Record<string, ContextNote> = {};
    // A prompt that stayed keeps its own note over that of one folded into it.
    for (const [key, note] of Object.entries(notes)) {
      const now = this.rekey(key);
      if (now && (now === key || !(now in notes))) kept[now] = note;
    }
    return kept;
  }

  /** The messages from `start` to `end`, when one follows the other. */
  private span(start: string, end: string): string[] | null {
    const first = start.split(':')[0];
    const ids: string[] = [];
    for (let id = end.split(':')[0]; id !== ROOT; id = this.nodes.get(id)!.parent) {
      ids.push(id);
      if (id === first) return ids;
    }
    return null;
  }

  /** Both copies' compressed stretches, those of `first` going before where they overlap. */
  joinBlocks(first: CompressionBlock[], second: CompressionBlock[]): CompressionBlock[] {
    const out: CompressionBlock[] = [];
    const covered = new Set<string>();
    // Each copy numbered its own, from b1.
    const used = new Set<string>();
    const relabel = (b: CompressionBlock): CompressionBlock => {
      let { id } = b;
      for (let n = 1; used.has(id); n++) id = `b${n}`;
      used.add(id);
      return { ...b, id, ...(b.children ? { children: b.children.map(relabel) } : {}) };
    };
    const add = (b: CompressionBlock, taken: Set<string>) => {
      const start = this.rekey(b.start);
      const end = this.rekey(b.end);
      const span = start && end && this.span(start, end);
      if (!span) {
        for (const child of b.children ?? []) add(child, taken);
        return;
      }
      if (span.some((id) => taken.has(id))) return;
      for (const m of span) covered.add(m);
      const moved = this.rereply(relabel(b));
      out.push({ ...moved, start: start!, end: end! });
    };
    // Two stretches of one copy may meet within a message, so only the other copy's are checked.
    for (const b of first) add(b, new Set());
    const taken = new Set(covered);
    for (const b of second) add(b, taken);
    return out;
  }
}

/** The key of the fork after a message, the same on every device. */
const forkAfter = (parent: string) => `after-${parent || 'start'}`;

const earlier = (x: Message, y: Message) => x.createdAt - y.createdAt || (x.id < y.id ? -1 : 1);

/** What a prompt says: its text and what's attached (by what it is, as each device names its files). */
function promptKey(m: Message): string {
  return JSON.stringify(
    m.content.flatMap((p): unknown[] => {
      if (p.type === 'text') return p.text.trim() ? [p.text.trim()] : [];
      if (p.type === 'image' || p.type === 'file') {
        const { name, size, mimeType, file } = p as { name?: string; size?: number; mimeType?: string; file?: string };
        return [name ? [p.type, name, size ?? null, mimeType ?? null] : [p.type, file ?? null]];
      }
      return [];
    })
  );
}

/** A reply with nothing in it, or that ended in an error. */
const isFailed = (m: Message) => m.status === 'error' || !m.content.some((p) => p.type !== 'text' || p.text.trim());

/** JSON with keys in a fixed order, so the same message reads the same wherever it was written. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v
  );
}

const settled = (m: Message) => (m.status === 'done' ? (m.interrupted ? 2 : 3) : m.status === 'error' ? 1 : 0);

/** The further along of two copies of a message: finished over cut off, then the one with more in it. */
function better(x: Message, y: Message): Message {
  if (x === y) return x;
  const rank = settled(y) - settled(x);
  if (rank) return rank > 0 ? y : x;
  // The common case is the very same message from both devices: a plain stringify settles that,
  // and sorting keys is only worth its cost when the two texts differ. Key order doesn't change a
  // JSON text's length, so the plain texts decide the size comparison too; the canonical form
  // breaks the tie only when two different texts happen to be the same length.
  const [ax, ay] = [JSON.stringify(x), JSON.stringify(y)];
  if (ax === ay) return x;
  if (ax.length !== ay.length) return ax.length > ay.length ? x : y;
  const [a, b] = [canonical(x), canonical(y)];
  return b.length > a.length || (b.length === a.length && b > a) ? y : x;
}
