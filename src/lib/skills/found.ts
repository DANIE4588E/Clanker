import { Directory, File } from 'expo-file-system';
import { desktopConfig, isDesktop, isWebClient, LocalError, localFetch, localJson } from '@/platform/desktop';
import { engineAsync } from '@/platform/link';
import { useFoundSkills, type FoundSkill } from '@/store/foundSkills';
import { useProjects } from '@/store/projects';
import { projectFolder } from '../workspace';
import { MAX_SKILL_BYTES, MAX_SKILL_FILES, parseSkillMd, SKILL_FILE, slugify } from './index';

/**
 * Skills already installed on this computer for other agents, found where those agents look: in the
 * home folder, and in a project's folder or the ones above it in its repository. Desktop only.
 */

/**
 * Where each agent keeps its skills, under the home folder and under a project. In order: of two
 * skills with one name, the first is used. Those not `on` are listed but off until switched on, as
 * their installers put sets there that have little to do with most chats.
 */
const PLACES: { home: string; project: string; on: boolean }[] = [
  // The folder agents share: Codex, DeepSeek Harness, Cursor, Gemini CLI and others all read it.
  { home: '.agents/skills', project: '.agents/skills', on: true },
  { home: '.dsh/skills', project: '.dsh/skills', on: true },
  { home: '.claude/skills', project: '.claude/skills', on: true },
  { home: '.codex/skills', project: '.codex/skills', on: true },
  { home: '.gemini/skills', project: '.gemini/skills', on: false },
  { home: '.copilot/skills', project: '.github/skills', on: false },
  { home: '.cursor/skills', project: '.cursor/skills', on: false },
  { home: '.config/opencode/skills', project: '.opencode/skills', on: false },
];

const MAX_PER_FOLDER = 200;
// The frontmatter is all that's needed to list a skill; its whole SKILL.md is read when it's loaded.
const HEAD_BYTES = 32 * 1024;
const MAX_PARENTS = 12;
// A reply looks again when the last look is older than this, and waits at most this long for it.
const FRESH_MS = 30_000;
const WAIT_MS = 3_000;

type Root = { uri: string; where: string; on: boolean };

const isNotFound = (e: unknown) => e instanceof LocalError && e.status === 404;

async function readHead(uri: string, folderName: string, root: Root): Promise<FoundSkill | null> {
  let text: string;
  try {
    const res = await localFetch(`/local/fs/read?path=${encodeURIComponent(new File(uri, SKILL_FILE).uri)}`, {
      headers: { Range: `bytes=0-${HEAD_BYTES - 1}` },
    });
    text = await res.text();
  } catch {
    // Not a skill's folder, or one that can't be read.
    return null;
  }
  const parsed = parseSkillMd(text);
  const name = slugify(parsed.name || folderName);
  if (!name || !parsed.description) return null;
  return { name, description: parsed.description, dir: uri, where: root.where, on: root.on, ...(parsed.manual ? { manual: true as const } : {}) };
}

async function skillsIn(root: Root): Promise<FoundSkill[]> {
  let entries: { name: string; dir: boolean }[];
  try {
    entries = (await localJson<{ entries: typeof entries }>('/local/fs/list', { path: root.uri })).entries;
  } catch (e) {
    if (isNotFound(e)) return [];
    throw e;
  }
  // Folders starting with a dot are an agent's own: Codex's built-in skills, Claude Code's trash.
  const dirs = entries.filter((e) => e.dir && !e.name.startsWith('.')).slice(0, MAX_PER_FOLDER);
  const found = await Promise.all(dirs.map((d) => readHead(new Directory(root.uri, d.name).uri, d.name, root)));
  return found.filter((s): s is FoundSkill => !!s);
}

async function skillsOf(roots: Root[]) {
  const byName = new Map<string, FoundSkill>();
  for (const skills of await Promise.all(roots.map(skillsIn))) for (const s of skills) if (!byName.has(s.name)) byName.set(s.name, s);
  return [...byName.values()];
}

function homeRoots(): Root[] {
  const home = desktopConfig()!.home;
  return PLACES.map((p) => ({ uri: new Directory(home, p.home).uri, where: `~/${p.home}`, on: p.on }));
}

/** The folder and those above it up to its repository's root; the folder alone outside a repository. */
async function repositoryFolders(folder: string): Promise<Directory[]> {
  const dirs = [new Directory(folder)];
  while (dirs.length <= MAX_PARENTS) {
    const at = dirs[dirs.length - 1];
    const { exists } = await localJson<{ exists: boolean }>('/local/fs/stat', { path: new File(at, '.git').uri });
    if (exists) return dirs;
    const parent = at.parentDirectory;
    if (parent.uri === at.uri || parent.uri.length <= 'file:///'.length) break;
    dirs.push(parent);
  }
  return dirs.slice(0, 1);
}

async function projectRoots(folder: string): Promise<Root[]> {
  const dirs = await repositoryFolders(folder);
  return dirs.flatMap((d) => PLACES.map((p) => ({ uri: new Directory(d, p.project).uri, where: `${d.name}/${p.project}`, on: p.on })));
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const HOME = '';
const looks = new Map<string, { at: number; done: Promise<void> }>();

/** Looks in the home folder (HOME) or a project's folder. What was found before stays if that fails. */
function look(where: string, force: boolean): Promise<void> {
  const last = looks.get(where);
  if (last && !force && Date.now() - last.at < FRESH_MS) return last.done;
  const done = (async () => {
    try {
      const found = await skillsOf(where === HOME ? homeRoots() : await projectRoots(where));
      const state = useFoundSkills.getState();
      if (where === HOME) {
        if (!same(state.user, found)) useFoundSkills.setState({ user: found });
      } else if (!same(state.projects[where] ?? [], found)) {
        useFoundSkills.setState({ projects: { ...state.projects, [where]: found } });
      }
    } catch (e) {
      looks.delete(where);
      console.warn('Couldn’t look for installed skills:', e);
    }
  })();
  looks.set(where, { at: Date.now(), done });
  return done;
}

/** Looks for skills a chat may use, before its reply. Quick when it looked lately, and never holds a reply up for long. */
export async function findSkillsFor(folder: string | undefined): Promise<void> {
  if (!isDesktop() || !useFoundSkills.getState().enabled) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all([look(HOME, false), folder ? look(folder, false) : undefined]),
    new Promise<void>((resolve) => (timer = setTimeout(resolve, WAIT_MS))),
  ]);
  clearTimeout(timer);
}

/** Looks everywhere again: the home folder, and the folder of every project here. */
export const refreshFoundSkills = engineAsync('skills.found', async () => {
  if (!isDesktop() || !useFoundSkills.getState().enabled) return;
  const folders = Object.keys(useProjects.getState().projects).flatMap((id) => projectFolder(id) ?? []);
  await Promise.all([HOME, ...new Set(folders)].map((f) => look(f, true)));
});

/** Looks once as the app starts, so "@" and the Skills page have them before the first reply. */
export function startFoundSkills() {
  if (!isDesktop() || isWebClient()) return;
  const start = () => {
    if (useProjects.persist.hasHydrated() && useFoundSkills.persist.hasHydrated()) void refreshFoundSkills();
  };
  const stops = [useProjects.persist.onFinishHydration(start), useFoundSkills.persist.onFinishHydration(start)];
  start();
  return () => stops.forEach((stop) => stop());
}

/** A found skill's folder as a plain path. */
export const foundPath = (skill: FoundSkill) =>
  decodeURIComponent(skill.dir.replace(/^file:\/\//, ''))
    .replace(/^\/(?=[A-Za-z]:)/, '')
    .replace(/\/+$/, '');

/** Its files besides the SKILL.md, or null when there are more, or larger ones, than a skill may have here. */
export async function foundSkillFiles(skill: FoundSkill): Promise<{ path: string; size: number }[] | null> {
  // One over the limit, and one for the SKILL.md itself.
  const { entries } = await localJson<{ entries: { path: string; size: number }[] }>('/local/fs/walk', { path: skill.dir, limit: MAX_SKILL_FILES + 2 });
  const files = entries.filter((f) => f.path !== SKILL_FILE);
  if (files.length > MAX_SKILL_FILES || files.reduce((n, f) => n + f.size, 0) > MAX_SKILL_BYTES) return null;
  return files.map(({ path, size }) => ({ path, size }));
}
