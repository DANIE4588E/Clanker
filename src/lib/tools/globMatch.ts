/**
 * The glob matcher behind list_files' `pattern` and search_files' `glob`, over workspace-relative
 * paths with `/` separators. It sits beside the tools instead of inside ./index.ts so it can be run
 * on its own (`node --test scripts/test-glob-match.mjs`).
 *
 * A pattern may hold:
 * - `*` inside one folder, `?` for one character, and `**` across folders: `src/**` is everything
 *   under `src/`, and a `**` sitting between two separators may stand for no folder at all, so a
 *   pattern of `src`, `**` and `index.ts` matches `src/index.ts` and `src/app/index.ts` alike.
 * - Character classes: a name of `[Tt][Oo][Dd][Oo].md`, `test-[0-9]*`, `[!_]*` (a leading `!` or
 *   `^` excludes what the class holds).
 * - Braces, whose parts may themselves be whole paths and hold any of the above, and nest:
 *   `{src/lib/**,src/components/**}` with `*.ts` after it, `*.{docx,pdf}`, `{a,{b,c}}` with a name
 *   after it.
 * - A pattern with no `/` matches a file's name in any folder, as most glob tools do.
 * - Several globs separated by commas, `src/*.ts,*.md`, each read on its own. A name that really
 *   holds the comma still matches too.
 *
 * Letter case is ignored. `\` is read as a folder separator and not as an escape (models write
 * Windows paths), so a name that really holds a `[`, `{` or `*` is matched with `*` or with the
 * folder above it instead. A class or brace group that never closes is matched as the plain text it
 * is, so turning a pattern into a RegExp never throws.
 */

/** The pattern as it means it: `/` separators, and no `./`, `workspace/` or stray separators around it. */
export const normalizeGlob = (glob: string) =>
  glob
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/?workspace\//, '')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/')
    .replace(/\/+$/, '');

/** A case-insensitive RegExp for the glob, over a workspace-relative path. */
export function globToRegex(glob: string): RegExp {
  const list = globList(glob);
  if (list.some((g) => g !== glob.trim())) return new RegExp([glob, ...list].map((g) => oneGlob(g).source).join('|'), 'i');
  return oneGlob(glob);
}

/** The globs of a comma-separated list; commas inside braces and classes belong to their glob. */
function globList(glob: string): string[] {
  const whole = `{${glob}}`;
  const group = braceAt(whole, 0);
  if (!group || group.next !== whole.length) return [glob]; // braces that don't pair up are text
  return group.alts.map((g) => g.trim()).filter(Boolean);
}

function oneGlob(glob: string): RegExp {
  const g = normalizeGlob(glob);
  if ((g.match(/\{/g)?.length ?? 0) > 64) throw new Error('Glob has too many brace groups (maximum 64).');
  // Brace parts are whole globs, so they are written out first: `{src/lib/**}/*.ts` is `src/lib/**/*.ts`.
  const parts = (expandBraces(g) ?? [g]).map(compile);
  // A pattern without a folder matches the name anywhere, as most glob tools do.
  const wrap = (body: string) => (g.includes('/') ? `^${body}$` : `(?:^|/)${body}$`);
  try {
    return new RegExp(wrap(parts.length === 1 ? parts[0] : `(?:${parts.join('|')})`), 'i');
  } catch {
    return new RegExp(wrap(escapeRe(g)), 'i'); // a class the regex engine still rejects, as text
  }
}

const MAX_COMBINATIONS = 256;

/**
 * The pattern with every brace group written out as its own whole glob, so the text after the group
 * is seen together with it: a group of `src/lib` and `**` with `/*.ts` after it has to read as the
 * two of them in a row, where the `**` and the separator fold into one another. Null past a sane
 * number of combinations, which leaves the groups to be matched where they stand.
 */
function expandBraces(g: string): string[] | null {
  let patterns = [''];
  let i = 0;
  while (i < g.length) {
    if (g[i] !== '{') {
      let end = i;
      while (end < g.length && g[end] !== '{') end++;
      const text = g.slice(i, end);
      patterns = patterns.map((p) => p + text);
      i = end;
      continue;
    }
    const group = braceAt(g, i);
    if (!group) {
      patterns = patterns.map((p) => p + '{'); // never closed, so plain text
      i++;
      continue;
    }
    const opts: string[] = [];
    for (const alt of group.alts) {
      opts.push(...(expandBraces(alt) ?? [alt]));
      if (opts.length > MAX_COMBINATIONS) return null;
    }
    const next: string[] = [];
    for (const p of patterns)
      for (const o of opts) {
        next.push(p + o);
        if (next.length > MAX_COMBINATIONS) return null;
      }
    patterns = next;
    i = group.next;
  }
  return patterns;
}

/** The glob as a regex body: every special of the glob language, and only those. */
function compile(g: string): string {
  let re = '';
  for (let i = 0; i < g.length; ) {
    const c = g[i];
    if (c === '*') {
      let stars = 0;
      while (g[i] === '*') {
        stars++;
        i++;
      }
      // `**/` stands for any number of folders, none included; a `**` loose in a name is any text.
      if (stars > 1 && g[i] === '/') {
        i++;
        re += '(?:[^/]*/)*';
      } else re += stars > 1 ? '.*' : '[^/]*';
      continue;
    }
    if (c === '?') {
      re += '[^/]';
      i++;
      continue;
    }
    if (c === '[') {
      const cls = classAt(g, i);
      if (cls) {
        re += cls.re;
        i = cls.next;
        continue;
      }
      re += '\\[';
      i++;
      continue;
    }
    if (c === '{') {
      const group = braceAt(g, i);
      // Where the expansion left a group in place (too many combinations), match it here.
      if (group) {
        re += `(?:${group.alts.map(compile).join('|')})`;
        i = group.next;
        continue;
      }
      re += '\\{';
      i++;
      continue;
    }
    re += escapeRe(c);
    i++;
  }
  return re;
}

/** Where the class opened at `i` closes (at its `]`), or -1 when it never does. A `]` first is a member. */
function classEnd(g: string, i: number): number {
  let j = i + 1;
  if (g[j] === '!' || g[j] === '^') j++;
  if (g[j] === ']') j++;
  while (j < g.length && g[j] !== ']') j++;
  return j < g.length ? j : -1;
}

/** The class at `i` as a regex one, and where the glob text after it starts; null when unclosed. */
function classAt(g: string, i: number): { re: string; next: number } | null {
  const end = classEnd(g, i);
  if (end < 0) return null;
  let from = i + 1;
  const negated = g[from] === '!' || g[from] === '^';
  if (negated) from++;
  const body = classBody(g.slice(from, end));
  if (!body) return null;
  return { re: negated ? `[^/${body}]` : `(?!/)[${body}]`, next: end + 1 };
}

/** A class's innards as regex: a `-` stays a range only where it really spans one. */
function classBody(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const start = raw[i];
    const stop = raw[i + 2];
    if (raw[i + 1] === '-' && stop !== undefined && stop !== ']') {
      out += start <= stop ? `${escapeClass(start)}-${escapeClass(stop)}` : `${escapeClass(start)}\\-${escapeClass(stop)}`;
      i += 2;
      continue;
    }
    out += escapeClass(start);
  }
  return out;
}

/** The `{...}` at `i` split on its top-level commas, and where the glob text after it starts; null when unclosed. */
function braceAt(g: string, i: number): { alts: string[]; next: number } | null {
  const alts: string[] = [];
  let depth = 0;
  let start = i + 1;
  for (let j = i + 1; j < g.length; j++) {
    const c = g[j];
    if (c === '[') {
      const end = classEnd(g, j);
      if (end > j) j = end; // a class holds its own commas and braces
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') {
      if (depth === 0) return { alts: [...alts, g.slice(start, j)], next: j + 1 };
      depth--;
    } else if (c === ',' && depth === 0) {
      alts.push(g.slice(start, j));
      start = j + 1;
    }
  }
  return null;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const escapeClass = (s: string) => s.replace(/[\\\]^-]/g, '\\$&');
