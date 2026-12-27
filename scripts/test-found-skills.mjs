// Skills installed for other agents (lib/skills/found), found on a real folder tree through a stand-in
// for the desktop host's file calls.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const nodeRequire = createRequire(path.join(root, 'package.json'));
const ts = nodeRequire('typescript');

function load(file, stubs) {
  const code = ts.transpileModule(fs.readFileSync(path.join(root, 'src', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  const require = (name) => {
    if (name in stubs) return stubs[name];
    if (name.startsWith('zustand')) return nodeRequire(name);
    throw new Error(`${file} imports ${name}, which the test doesn't stub`);
  };
  vm.runInThisContext(`(function(require,module,exports){${code}\n})`, { filename: file })(require, module, module.exports);
  return module.exports;
}

const uriOf = (parts) => {
  const [first, ...rest] = parts.map((p) => (typeof p === 'string' ? p : p.uri));
  const start = first.startsWith('file:') ? first : pathToFileURL(first).href;
  return [start.replace(/\/+$/, ''), ...rest.flatMap((p) => p.split('/')).filter(Boolean).map(encodeURIComponent)].join('/');
};
const nameOf = (uri) => decodeURIComponent(uri.replace(/\/+$/, '').split('/').pop());
class File {
  constructor(...parts) { this.uri = uriOf(parts); }
  textSync() { return fs.readFileSync(new URL(this.uri), 'utf8'); }
}
class Directory {
  constructor(...parts) { this.uri = `${uriOf(parts)}/`; }
  get name() { return nameOf(this.uri); }
  get parentDirectory() { return new Directory(this.uri.replace(/\/+$/, '').replace(/\/[^/]*$/, '')); }
}
class LocalError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

/** A computer with a home folder and projects, and the app's modules on it. */
function computer(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-skills-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, 'home');
  fs.mkdirSync(home);
  const world = { failing: false, own: {}, folders: {}, chats: {} };
  const localJson = async (route, { path: uri, limit }) => {
    if (world.failing) throw new LocalError('broken', 500);
    const at = new URL(uri);
    if (route.endsWith('/stat')) return { exists: fs.existsSync(at) };
    if (!fs.existsSync(at)) throw new LocalError('missing', 404);
    if (route.endsWith('/list')) return { entries: fs.readdirSync(at).map((name) => ({ name, dir: fs.statSync(new URL(encodeURIComponent(name), at)).isDirectory() })) };
    const entries = fs.readdirSync(at, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => {
      const full = path.join(e.parentPath, e.name);
      return { path: path.relative(fileURLToPath(at), full).replaceAll('\\', '/'), size: fs.statSync(full).size };
    });
    return { entries: entries.slice(0, limit) };
  };
  const localFetch = async (route) => {
    const at = new URL(decodeURIComponent(route.split('path=')[1]));
    if (!fs.existsSync(at)) throw new LocalError('missing', 404);
    return { text: async () => fs.readFileSync(at, 'utf8') };
  };
  const disk = new Map();
  const found = load('store/foundSkills.ts', {
    '@/lib/mirror': { mirror() {} },
    '@/lib/storage': { jsonFileStorage: { getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => disk.set(k, v), removeItem: (k) => disk.delete(k) } },
  });
  const fileSystem = { File, Directory, Paths: { document: new Directory(base) } };
  const skillsStore = {
    useSkills: { getState: () => ({ skills: world.own }) },
    enabledSkills: () => Object.values(world.own).filter((s) => s.enabled).map(({ name, description }) => ({ name, description })),
  };
  const workspace = { projectFolder: (id) => world.folders[id] };
  const skills = load('lib/skills/index.ts', {
    'expo-file-system': fileSystem,
    '@/store/chats': { useChats: { getState: () => ({ conversations: world.chats }) } },
    '@/store/foundSkills': found,
    '@/store/settings': {},
    '@/store/skills': skillsStore,
    '../projects': { projectOf: (id) => (world.chats[id]?.projectId ? { id: world.chats[id].projectId } : undefined) },
    '../workspace': workspace,
  });
  const scan = load('lib/skills/found.ts', {
    'expo-file-system': fileSystem,
    '@/platform/desktop': { desktopConfig: () => ({ home }), isDesktop: () => true, isWebClient: () => false, LocalError, localFetch, localJson },
    '@/platform/link': { engineAsync: (_, fn) => fn },
    '@/store/foundSkills': found,
    '@/store/projects': { useProjects: { getState: () => ({ projects: world.folders }) } },
    '../workspace': workspace,
    './index': skills,
  });
  const add = (at, name, extra = '', body = 'Do it.') => {
    const dir = path.join(base, at, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} from ${at}\n${extra}---\n\n${body}\n`);
    return dir;
  };
  return { ...scan, ...skills, store: found.useFoundSkills, world, base, home, add };
}

const names = (skills) => skills.map((s) => s.name);

test('finds the skills of other agents in the home folder, the first of a name winning', async (t) => {
  const c = computer(t);
  c.add('home/.claude/skills', 'review');
  c.add('home/.agents/skills', 'review');
  c.add('home/.dsh/skills', 'ship');
  c.add('home/.codex/skills/.system', 'imagegen');
  c.add('home/.gemini/skills', 'bigquery');
  fs.mkdirSync(path.join(c.home, '.claude/skills/not-a-skill'));
  await c.refreshFoundSkills();
  assert.deepEqual(names(c.offeredSkills(null)), ['review', 'ship']);
  assert.equal(c.offeredSkills(null)[0].description, 'review from home/.agents/skills');
  // Listed, but off until switched on.
  assert.ok(names(c.store.getState().user).includes('bigquery'));
  c.store.getState().choose('bigquery', true);
  c.store.getState().choose('ship', false);
  assert.deepEqual(names(c.offeredSkills(null)), ['bigquery', 'review']);
  c.store.getState().setEnabled(false);
  assert.deepEqual(c.offeredSkills(null), []);
});

test('follows links to skill folders, as skill installers make them', async (t) => {
  const c = computer(t);
  const real = c.add('elsewhere', 'linked');
  fs.mkdirSync(path.join(c.home, '.claude/skills'), { recursive: true });
  fs.symlinkSync(real, path.join(c.home, '.claude/skills/linked'), 'junction');
  await c.refreshFoundSkills();
  assert.deepEqual(names(c.offeredSkills(null)), ['linked']);
});

test("Clanker's own skill of the same name is used, even when it is off", async (t) => {
  const c = computer(t);
  c.add('home/.agents/skills', 'review');
  await c.refreshFoundSkills();
  c.world.own = { review: { name: 'review', description: 'mine', enabled: true } };
  assert.deepEqual(c.offeredSkills(null), [{ name: 'review', description: 'mine' }]);
  c.world.own.review.enabled = false;
  assert.deepEqual(c.offeredSkills(null), []);
});

test("a project's skills reach only its chats, from its folder up to the repository's root", async (t) => {
  const c = computer(t);
  c.add('home/.agents/skills', 'deploy');
  c.add('repo/.agents/skills', 'deploy');
  c.add('repo/app/.claude/skills', 'local');
  c.add('.agents/skills', 'outside');
  fs.mkdirSync(path.join(c.base, 'repo/.git'));
  c.world.folders = { p: path.join(c.base, 'repo/app') };
  c.world.chats = { in: { id: 'in', projectId: 'p' }, out: { id: 'out' } };
  await c.findSkillsFor(c.skillFolder('in'));
  assert.deepEqual(c.offeredSkills('in').map((s) => s.description), ['deploy from repo/.agents/skills', 'local from repo/app/.claude/skills']);
  assert.deepEqual(c.offeredSkills('out').map((s) => s.description), ['deploy from home/.agents/skills']);
  assert.match(c.usableSkillMd('local', 'in'), /Do it\./);
});

test('outside a repository, folders above the project are left alone', async (t) => {
  const c = computer(t);
  c.add('work/.agents/skills', 'above');
  c.add('work/app/.agents/skills', 'here');
  c.world.folders = { p: path.join(c.base, 'work/app') };
  c.world.chats = { in: { id: 'in', projectId: 'p' } };
  await c.findSkillsFor(c.skillFolder('in'));
  assert.ok(!names(c.offeredSkills('in')).includes('above'));
  assert.ok(names(c.offeredSkills('in')).includes('here'));
});

test('a skill for the user to name is usable but not offered to models', async (t) => {
  const c = computer(t);
  c.add('home/.agents/skills', 'release', 'disable-model-invocation: true\n');
  await c.refreshFoundSkills();
  assert.deepEqual(c.offeredSkills(null), []);
  assert.deepEqual(names(c.usableSkills(null)), ['release']);
});

test('a look that fails keeps what was found; a skill removed since is gone', async (t) => {
  const c = computer(t);
  const dir = c.add('home/.agents/skills', 'review');
  await c.refreshFoundSkills();
  const warn = console.warn;
  console.warn = () => {};
  c.world.failing = true;
  await c.refreshFoundSkills();
  console.warn = warn;
  assert.deepEqual(names(c.offeredSkills(null)), ['review']);
  c.world.failing = false;
  fs.rmSync(dir, { recursive: true });
  await c.refreshFoundSkills();
  assert.deepEqual(c.offeredSkills(null), []);
});

test('lists its files, or says there are too many to copy', async (t) => {
  const c = computer(t);
  const dir = c.add('home/.agents/skills', 'tools');
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.writeFileSync(path.join(dir, 'scripts/run.py'), 'print(1)');
  await c.refreshFoundSkills();
  const skill = c.store.getState().user[0];
  assert.deepEqual(await c.foundSkillFiles(skill), [{ path: 'scripts/run.py', size: 8 }]);
  for (let i = 0; i < c.MAX_SKILL_FILES; i++) fs.writeFileSync(path.join(dir, `f${i}.txt`), '');
  assert.equal(await c.foundSkillFiles(skill), null);
});

test("many found skills don't shorten the descriptions of the user's own", (t) => {
  const c = computer(t);
  const long = 'x'.repeat(300);
  const found = Array.from({ length: 60 }, (_, i) => ({ name: `a-${i}`, description: long, found: true }));
  const text = c.skillsSection([...found, { name: 'mine', description: 'My way' }], { manage: false });
  assert.match(text, /- mine: My way/);
  assert.match(text, /- a-0: x{250}…/);
  assert.match(text, /- a-59\n/);
});
