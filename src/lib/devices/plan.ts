/**
 * Works out what a sync with another device has to do, from what each side has. Pure: no stores, no
 * I/O (see ./sync, which carries it out).
 *
 * Every item has a revision on each device, which moves when it changes there. Both sides remember
 * the pair of revisions at which they last matched, so each can tell what changed on either since.
 */

/** "<kind>:<id>", as "c:<chat id>" (see ./sources). */
export type Key = string;

/** A revision on each side at which an item was the same on both; null where it was on neither. */
export type Match = [here: number | null, there: number | null];

export type Manifest = {
  /** Changes when a chat is ready to sync, so file replies can signal new messages. */
  chatVersion?: number;
  /** The clock there, to compare times of change by. */
  now: number;
  items: Record<Key, number>;
  /** Items to leave alone for now: a reply is being written in them. */
  busy: Key[];
  /** Items that stay on that device. */
  held: Key[];
  /** Whether each chat syncs, where its user ever said, and when. */
  choices: Record<string, { off: boolean; at: number }>;
};

export type Plan = {
  pull: Key[];
  push: Key[];
  deleteHere: Key[];
  deleteThere: Key[];
  /** Changed on both sides. */
  both: Key[];
  /** Gone from both sides, or no longer syncing: nothing to remember. */
  forget: Key[];
};

export function planSync(here: Manifest, there: Manifest, matches: Record<Key, Match>): Plan {
  const plan: Plan = { pull: [], push: [], deleteHere: [], deleteThere: [], both: [], forget: [] };
  const held = new Set([...here.held, ...there.held]);
  const skip = new Set([...here.busy, ...there.busy, ...held]);
  // A chat that stopped syncing starts over if it syncs again: whatever happened meanwhile is merged.
  for (const key of held) if (matches[key]) plan.forget.push(key);
  for (const key of new Set([...Object.keys(here.items), ...Object.keys(there.items), ...Object.keys(matches)])) {
    if (skip.has(key)) continue;
    const l = here.items[key];
    const r = there.items[key];
    const [seenL, seenR] = matches[key] ?? [null, null];
    if (l !== undefined && r !== undefined) {
      const changedL = l !== seenL;
      const changedR = r !== seenR;
      if (changedL && changedR) plan.both.push(key);
      else if (changedL) plan.push.push(key);
      else if (changedR) plan.pull.push(key);
    } else if (l !== undefined) {
      // Not there: it never was, or it was deleted, which counts unless it changed here since.
      (seenR === null || l !== seenL ? plan.push : plan.deleteHere).push(key);
    } else if (r !== undefined) {
      (seenL === null || r !== seenR ? plan.pull : plan.deleteThere).push(key);
    } else plan.forget.push(key);
  }
  return plan;
}

/** Whether the version here is the newer, allowing for the other clock being off. */
export function newerHere(key: Key, here: Manifest, there: Manifest): boolean {
  const off = there.now - here.now;
  const skew = Math.abs(off) > 5000 ? off : 0;
  return here.items[key] >= there.items[key] - skew;
}

// ---- Files -----------------------------------------------------------------------------------

export type FileEntry = { path: string; size: number; mtime: number; hash: string };
/** Files of one workspace. `skipped` ones are there but don't sync (too big). */
export type Listing = { now: number; files: FileEntry[]; skipped: string[] };

export type FileStep =
  | { do: 'pull' | 'push' | 'deleteHere' | 'deleteThere' | 'same'; path: string }
  /** Both changed it: the newer stays, the other is kept beside it. */
  | { do: 'both'; path: string; newer: 'here' | 'there' };

/** `base`: each file's hash when both sides last had the same one. */
export function planFiles(here: Listing, there: Listing, base: Record<string, string>): FileStep[] {
  const l = new Map(here.files.map((f) => [f.path, f]));
  const r = new Map(there.files.map((f) => [f.path, f]));
  const skipped = new Set([...here.skipped, ...there.skipped]);
  const off = there.now - here.now;
  const skew = Math.abs(off) > 5000 ? off : 0;
  const steps: FileStep[] = [];
  for (const path of [...new Set([...l.keys(), ...r.keys(), ...Object.keys(base)])].sort()) {
    if (skipped.has(path)) continue;
    const a = l.get(path);
    const b = r.get(path);
    const was = base[path];
    if (a?.hash === b?.hash) {
      if (a) steps.push({ do: 'same', path });
    } else if (a?.hash === was) steps.push({ do: b ? 'pull' : 'deleteHere', path });
    else if (b?.hash === was) steps.push({ do: a ? 'push' : 'deleteThere', path });
    // Deleted on one side and changed on the other: the change stays.
    else if (!a) steps.push({ do: 'pull', path });
    else if (!b) steps.push({ do: 'push', path });
    else steps.push({ do: 'both', path, newer: a.mtime >= b.mtime - skew ? 'here' : 'there' });
  }
  return steps;
}

/** The name the older of two versions of a file is kept under: "report (from Phone).pdf". */
export function keptName(path: string, from: string, taken: (path: string) => boolean): string {
  const slash = path.lastIndexOf('/') + 1;
  const name = path.slice(slash);
  const dot = name.lastIndexOf('.') > 0 ? name.lastIndexOf('.') : name.length;
  const label = from.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'other device';
  for (let i = 1; ; i++) {
    const kept = `${path.slice(0, slash)}${name.slice(0, dot)} (from ${label}${i > 1 ? ` ${i}` : ''})${name.slice(dot)}`;
    if (!taken(kept)) return kept;
  }
}
