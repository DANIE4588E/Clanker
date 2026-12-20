import { splitNotes } from './notes';
import { sitesOf, type Site } from './sources';
import type { ContentPart, ToolPart } from './providers';

/**
 * What a reply is made of, worked out again as it streams.
 *
 * A reply re-renders with every streamed token (the store writes a new message every flush), so
 * these are folds over its parts rather than passes over them: parts are replaced rather than
 * changed, and a flush only touches the last part or adds one, so each part is read once rather
 * than once per token. Long replies — a few hundred thoughts, calls and steps — are otherwise
 * re-read end to end twenty-five times a second.
 */

/** Runs of text merged into one markdown block, with thoughts and tool calls between them, in reply order. */
export type Segment =
  | { kind: 'text'; text: string; at?: number }
  | { kind: 'tool'; part: ToolPart }
  | { kind: 'thought'; text: string; ms?: number };

export function segmentsOf(content: ContentPart[], reasoning?: string, thoughtMs?: number): Segment[] {
  // Replies saved before thoughts were content parts keep theirs in one block at the top.
  const out: Segment[] = reasoning ? [{ kind: 'thought', text: reasoning, ms: thoughtMs }] : [];
  for (const part of content) {
    const last = out[out.length - 1];
    if (part.type === 'text') {
      if (last?.kind === 'text') last.text += part.text;
      else out.push({ kind: 'text', text: part.text, at: part.at });
    } else if (part.type === 'tool') out.push({ kind: 'tool', part });
    else if (part.type === 'thought') out.push({ kind: 'thought', text: part.text, ms: part.ms });
  }
  return out;
}

/** A fold of a list's first `count` parts, made from `parts`. */
export type Snapshot<S> = { parts: readonly unknown[]; count: number; state: S };

/**
 * Folds `parts` with `step`, picking up from the fold of a prefix made for an earlier version of
 * the same list. Parts are replaced rather than changed, and a streaming reply only changes its
 * last part or adds more, so all but the newest parts fold once rather than on every token.
 * Keep only the latest prefix per reply. Keying by each successive part retains every previous
 * array and state for as long as the reply lives, using quadratic space. Shared first parts
 * (forks) are safe: check the entire prefix by identity before reusing it.
 */
export function foldParts<T extends object, S>(
  parts: readonly T[],
  cache: WeakMap<T, Snapshot<S>>,
  init: () => S,
  copy: (state: S) => S,
  step: (state: S, part: T) => void
): S {
  const n = parts.length;
  let state: S | null = null;
  let from = 0;
  const snap = n > 1 ? cache.get(parts[0]) : undefined;
  if (snap && snap.count < n) {
    let same = true;
    for (let i = 1; i < snap.count && same; i++) same = snap.parts[i] === parts[i];
    if (same) {
      state = copy(snap.state);
      from = snap.count;
    }
  }
  state ??= init();
  for (let i = from; i < n - 1; i++) step(state, parts[i]);
  if (n >= 2 && from < n - 1) cache.set(parts[0], { parts: parts.slice(0, -1), count: n - 1, state: copy(state) });
  if (n >= 1 && from < n) step(state, parts[n - 1]);
  return state;
}

const segmentSnapshots = new WeakMap<ContentPart, Snapshot<Segment[]>>();

/** segmentsOf for a reply without top-level reasoning, folded incrementally as it streams. */
export function streamedSegments(content: ContentPart[]): Segment[] {
  return foldParts<ContentPart, Segment[]>(
    content,
    segmentSnapshots,
    () => [],
    (s) => s.slice(),
    (out, part) => {
      const last = out[out.length - 1];
      if (part.type === 'text') {
        // A new segment rather than a longer one: snapshots share the segments they hold.
        if (last?.kind === 'text') out[out.length - 1] = { kind: 'text', text: last.text + part.text, at: last.at };
        else out.push({ kind: 'text', text: part.text, at: part.at });
      } else if (part.type === 'tool') out.push({ kind: 'tool', part });
      else if (part.type === 'thought') out.push({ kind: 'thought', text: part.text, ms: part.ms });
    }
  );
}

type SiteFold = { sites: Map<string, Site>; searched: boolean };
const siteSnapshots = new WeakMap<ContentPart, Snapshot<SiteFold>>();

/** sitesOf, folded incrementally as the reply streams. */
export function streamedSites(content: ContentPart[]): { sites: Site[]; searched: boolean } {
  const fold = foldParts<ContentPart, SiteFold>(
    content,
    siteSnapshots,
    () => ({ sites: new Map(), searched: false }),
    (s) => ({ sites: new Map(s.sites), searched: s.searched }),
    (s, part) => {
      if (part.type !== 'tool') return;
      // sitesOf for one part, added to what came before it.
      const one = sitesOf([part]);
      s.searched ||= one.searched;
      for (const site of one.sites) if (!s.sites.has(site.host)) s.sites.set(site.host, site);
    }
  );
  return { sites: [...fold.sites.values()], searched: fold.searched };
}

// Use the merged text so a note tag or code fence split across parts still works.
// streamedSegments preserves the identity of completed segments across updates.
const taggedSegments = new WeakMap<Segment, boolean>();
export function streamedTagged(segments: Segment[]): boolean {
  return segments.some((s) => {
    if (s.kind !== 'text') return false;
    const known = taggedSegments.get(s);
    if (known !== undefined) return known;
    const tagged = splitNotes(s.text).some((p) => p.note);
    taggedSegments.set(s, tagged);
    return tagged;
  });
}
