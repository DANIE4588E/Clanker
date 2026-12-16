/**
 * Differences between two versions of a state, small enough to send as a reply streams: what the
 * desktop app's page sends the web version's (see lib/mirror). State is JSON data that's replaced
 * rather than changed, so whatever is the same object in both versions is the same, unread.
 *
 * Each step is [path, what, ...]:
 * - `s` sets the value there, `d` deletes the key
 * - `a` adds text to the end of a string
 * - `p` replaces `count` items from `at` on in an array with `items`
 */
export type Step =
  | [path: Path, what: 's', value: unknown]
  | [path: Path, what: 'd']
  | [path: Path, what: 'a', text: string]
  | [path: Path, what: 'p', at: number, count: number, items: unknown[]];

export type Path = (string | number)[];

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The steps that turn `from` into `to`. A field set to undefined counts as one that isn't there, as in JSON. */
export function diff(from: unknown, to: unknown, path: Path = [], out: Step[] = []): Step[] {
  if (Object.is(from, to)) return out;
  if (typeof from === 'string' && typeof to === 'string') {
    if (from && to.length > from.length && to.startsWith(from)) out.push([path, 'a', to.slice(from.length)]);
    else out.push([path, 's', to]);
    return out;
  }
  if (Array.isArray(from) && Array.isArray(to)) {
    const least = Math.min(from.length, to.length);
    let start = 0;
    while (start < least && from[start] === to[start]) start++;
    let end = 0;
    while (end < least - start && from[from.length - 1 - end] === to[to.length - 1 - end]) end++;
    const count = from.length - start - end;
    // As many as before: each changed on its own (the message being written, say).
    if (from.length === to.length) for (let i = start; i < start + count; i++) diff(from[i], to[i], [...path, i], out);
    else out.push([path, 'p', start, count, to.slice(start, to.length - end)]);
    return out;
  }
  if (isRecord(from) && isRecord(to)) {
    for (const key of Object.keys(from)) if (from[key] !== undefined && to[key] === undefined) out.push([[...path, key], 'd']);
    for (const key of Object.keys(to)) {
      if (to[key] === undefined) continue;
      if (from[key] === undefined) out.push([[...path, key], 's', to[key]]);
      else diff(from[key], to[key], [...path, key], out);
    }
    return out;
  }
  // In an array an undefined has its place, which JSON keeps as null.
  out.push([path, 's', to]);
  return out;
}

function applyStep(value: unknown, step: Step, depth: number): unknown {
  const path = step[0];
  if (depth === path.length) {
    if (step[1] === 's') return step[2];
    if (step[1] === 'a') return `${value ?? ''}${step[2]}`;
    if (step[1] === 'p') {
      const list = Array.isArray(value) ? value : [];
      return [...list.slice(0, step[2]), ...step[4], ...list.slice(step[2] + step[3])];
    }
    return undefined;
  }
  const key = path[depth];
  const last = depth === path.length - 1;
  if (Array.isArray(value)) {
    const next = value.slice();
    next[key as number] = applyStep(value[key as number], step, depth + 1);
    return next;
  }
  const record = isRecord(value) ? value : {};
  if (last && step[1] === 'd') {
    const { [key]: _, ...rest } = record;
    return rest;
  }
  return { ...record, [key]: applyStep(record[key], step, depth + 1) };
}

/** `value` with the steps applied: a new version, which shares whatever didn't change. */
export function patched<T>(value: T, steps: Step[]): T {
  let out: unknown = value;
  for (const step of steps) out = applyStep(out, step, 0);
  return out as T;
}
