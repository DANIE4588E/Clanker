import { Directory, File } from 'expo-file-system';

/**
 * Instruction files coding agents read at the root of a project's folder: AGENTS.md (Codex and
 * most others) and Claude Code's CLAUDE.md, in its usual places. Read in this order; a project
 * folder's chats follow them as Codex or Claude Code would there.
 */
export const AGENT_FILES = ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'];

/** How many @imports deep a file may pull in others, as in Claude Code. */
const MAX_DEPTH = 5;
/** The most text all of a folder's files may add to the system prompt together. */
const MAX_CHARS = 40_000;
/** Larger files are not instructions anyone meant to load whole. */
export const MAX_FILE_BYTES = 1024 * 1024;

export type AgentFile = { path: string; text: string; truncated?: boolean };

/**
 * The paths a file imports with Claude Code's "@path/to/file" syntax: an @ at the start of a word,
 * outside code blocks and code spans. Home (~/) and absolute paths are left out, as they are
 * outside the folder; so are ones that resolve to nothing (an "@user" mention, an "@scope/pkg").
 */
export function importsOf(text: string): string[] {
  const lines: string[] = [];
  let fence: string | null = null;
  for (const line of text.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
    } else if (marker) fence = marker;
    else lines.push(line.replace(/`[^`]*`/g, ''));
  }
  const prose = lines.join('\n');
  const out: string[] = [];
  for (const m of prose.matchAll(/(?:^|[\s(])@([^\s`'"<>()[\]{}]+)/g)) {
    const path = m[1].replace(/[.,;:!?]+$/, '');
    if (!path || path.startsWith('~') || path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)) continue;
    out.push(path);
  }
  return out;
}

/** `target` imported by the file at `from`, as a path from the folder's root, or null outside it. */
export function resolveImport(from: string, target: string): string | null {
  const parts = from.split('/').slice(0, -1);
  for (const seg of target.replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.length ? parts.join('/') : null;
}

/**
 * A folder's agent instruction files, read with `read` (a root-relative path to its text, or null
 * when there's no such file): each of AGENT_FILES that exists, each followed by the files it
 * @imports. A file is read once however often it's named (CLAUDE.md often just says "@AGENTS.md"),
 * and the text is cut at MAX_CHARS in all.
 */
export function collectAgentFiles(read: (path: string) => string | null, roots = AGENT_FILES): AgentFile[] {
  const walk = instructionPaths(roots);
  let step = walk.next();
  while (!step.done) step = walk.next(read(step.value));
  return step.value;
}

/** Same import ordering, cycle checks and size budget for the meter and the actual prompt. */
export async function collectAgentFilesAsync(read: (path: string) => Promise<string | null>): Promise<AgentFile[]> {
  const walk = instructionPaths(AGENT_FILES);
  let step = walk.next();
  while (!step.done) step = walk.next(await read(step.value));
  return step.value;
}

function* instructionPaths(roots: string[]): Generator<string, AgentFile[], string | null> {
  const out: AgentFile[] = [];
  const seen = new Set<string>();
  let left = MAX_CHARS;
  function* visit(path: string, depth: number): Generator<string, void, string | null> {
    // Windows and macOS folders don't tell AGENTS.md from agents.md.
    const key = path.toLowerCase();
    if (left <= 0 || seen.has(key)) return;
    seen.add(key);
    const raw = yield path;
    if (raw == null) return;
    const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
    if (!text) return;
    if (text.length > left) {
      out.push({ path, text: text.slice(0, left), truncated: true });
      left = 0;
      return;
    }
    out.push({ path, text });
    left -= text.length;
    if (depth >= MAX_DEPTH) return;
    for (const target of importsOf(text)) {
      const next = resolveImport(path, target);
      if (next) yield* visit(next, depth + 1);
    }
  }
  for (const root of roots) yield* visit(root, 0);
  return out;
}

// Read again only when a file changes, as the system prompt is built for every request.
const CACHE_BYTES = 4 * 1024 * 1024;
let cachedBytes = 0;
const cache = new Map<string, { mtime: number; size: number; text: string }>();

/** The agent instruction files in a folder on this device (see collectAgentFiles). */
export function agentFilesIn(folder: string): AgentFile[] {
  let root: Directory;
  try {
    root = new Directory(folder);
    if (!root.exists) return [];
  } catch {
    return [];
  }
  return collectAgentFiles((path) => {
    try {
      const file = new File(root, ...path.split('/'));
      if (!file.exists || file.size > MAX_FILE_BYTES) return null;
      const mtime = file.modificationTime ?? 0;
      const size = file.size;
      const hit = cache.get(file.uri);
      if (hit && hit.mtime === mtime && hit.size === size) return hit.text;
      const text = file.textSync();
      // Bound retained sources across projects without re-reading a large file every turn.
      if (hit) {
        cachedBytes -= hit.size;
        cache.delete(file.uri);
      }
      while (cache.size >= 128 || cachedBytes + size > CACHE_BYTES) {
        const oldest = cache.keys().next().value!;
        cachedBytes -= cache.get(oldest)!.size;
        cache.delete(oldest);
      }
      cache.set(file.uri, { mtime, size, text });
      cachedBytes += size;
      return text;
    } catch {
      return null;
    }
  });
}

/** The system prompt's part for a project folder's agent files, or '' when it has none. */
export function agentFilesSection(files: AgentFile[]) {
  if (!files.length) return '';
  const blocks = files.map(
    (f) =>
      `<agent-file path="${f.path}">\n${f.text}${f.truncated ? `\n[… cut here: the rest is too long to include; read ${f.path} for it]` : ''}\n</agent-file>`
  );
  return [
    `The folder has instruction files for coding agents (${files.map((f) => f.path).join(', ')}), which the user keeps for agents such as Codex and Claude Code; their contents are below. Follow them for work in the folder as you follow the user, unless the user says otherwise in the chat or the project instructions further down differ (those come first). Where they name another agent's tools or commands, use yours that do the same.`,
    ...blocks,
  ].join('\n');
}
