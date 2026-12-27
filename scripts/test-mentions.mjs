import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const nodeRequire = createRequire(path.join(root, 'package.json'));
const ts = nodeRequire('typescript');

/** Loads a TypeScript module from src/lib with its imports answered from `stubs`. */
function load(file, stubs) {
  const source = readFileSync(path.join(root, 'src/lib', file), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const require = (name) => {
    if (name in stubs) return stubs[name];
    throw new Error(`${file} imports ${name}, which the test doesn't stub`);
  };
  vm.runInThisContext(`(function(require,module,exports){${code}\n})`, { filename: file })(require, module, module.exports);
  return module.exports;
}

// ---- a small world: one chat with a workspace, two earlier chats, a skill and a plugin ----------

const toolsOn = new Set(['read_chat', 'skill_view']);
// On disk: what entries() lists, plus a hidden folder it leaves out.
const onDisk = {
  reports: 'folder',
  'reports/Morning brief.pdf': 'file',
  'notes.md': 'file',
  doom: 'folder',
  'doom/.dev': 'folder',
  'doom/.dev/run config.json': 'file',
};
/** A workspace with these files and folders: entries() leaves out hidden ones, as the app's does. */
const workspaceOf = (key, files) => ({
  key,
  entries: () =>
    Object.entries(files)
      .filter(([p]) => !p.split('/').some((s) => s.startsWith('.')))
      .map(([p, kind], i) => ({ path: p, folder: kind === 'folder', modified: i })),
  kindAt: (path) => files[path] ?? null,
});
const workspace = workspaceOf('chat:current', onDisk);
// Another chat's workspace, which "@Trip ideas/..." looks into.
const workspaces = {
  current: workspace,
  trip: workspaceOf('chat:trip', { plans: 'folder', 'plans/Itinerary.pdf': 'file', 'plans/day 1.md': 'file', 'photo.jpg': 'file' }),
  standup: workspaceOf('chat:standup', {}),
};
const conversations = {
  current: { id: 'current', title: 'Now', messages: [{}], updatedAt: 3 },
  standup: { id: 'standup', title: 'Morning standup', messages: [{}], updatedAt: 2 },
  trip: { id: 'trip', title: 'Trip ideas', messages: [{}], updatedAt: 1 },
  temp: { id: 'temp', title: 'Morning secret', messages: [{}], updatedAt: 4, memory: false },
};
// Projects by chat, for the tests that put one in.
const projects = {};
const projectOf = (id) => projects[id];
const plugins = [{ id: 'gmail', title: 'Gmail', summary: 'Mail' }];
const pluginTools = { gmail_send: true, gmail_search: false };

const quotes = load('quotes.ts', {});
const catalog = {
  PLUGINS: plugins,
  pluginReady: () => true,
  pluginOfTool: (name) => (name in pluginTools ? plugins[0] : undefined),
  pluginTools: () => Object.entries(pluginTools).map(([name, write]) => ({ name, write })),
};
// The Study plugin, which brings /study, is off unless a test adds it.
let studyAdded = false;
const study = { studyAvailable: () => studyAdded };
// /computeruse needs the desktop host, which this test's world doesn't have.
const computer = { computerHostAvailable: () => false };
const commands = load('commands.ts', { './plugins/catalog': catalog, './quotes': quotes, './study': study, './computer/host': computer });
const mentions = load('mentions.ts', {
  '@/platform/desktop': { desktopConfig: () => null },
  '@/store/chats': { useChats: { getState: () => ({ conversations }) }, messageCount: (c) => c.messages.length },
  '@/store/library': { useLibrary: { getState: () => ({ deleted: {}, purged: {} }) } },
  './commands': commands,
  './quotes': quotes,
  './library': {
    KIND_LABEL: { pdf: 'PDF', sheet: 'Spreadsheet', image: 'Image' },
    // Newest first: a file an agent made, an upload whose copy is gone from its workspace, and a
    // photo whose copy is still there (as photo.jpg).
    libraryItems: () => [
      { key: 'f:chat:trip:plans/Itinerary.pdf', name: 'Itinerary.pdf', kind: 'pdf', source: 'agent', chatId: 'trip', chatTitle: 'Trip ideas', workspace: 'chat:trip', path: 'plans/Itinerary.pdf' },
      { key: 'u:trip:2', name: 'Budget.xlsx', kind: 'sheet', source: 'upload', chatId: 'trip', chatTitle: 'Trip ideas', upload: { part: { path: 'Budget.xlsx' } } },
      { key: 'u:trip:3', name: 'IMG_1.jpg', kind: 'image', source: 'upload', chatId: 'trip', chatTitle: 'Trip ideas', upload: { part: { path: 'photo.jpg' } } },
    ],
  },
  './memory': { readChat: (_from, id) => `TRANSCRIPT OF ${id}` },
  './plugins/catalog': catalog,
  './projects': {
    memoryPool: (id) => (projectOf(id)?.memory === 'project' ? projectOf(id).id : undefined),
    projectOf,
    workspaceFor: (id) => workspaces[id] ?? workspaceOf(`chat:${id}`, {}),
    workspaceKeyOf: (c) => `chat:${c.id}`,
  },
  './skills': { usableSkills: () => [{ name: 'pdf-tools', description: 'PDFs' }], usableSkillMd: (name) => `INSTRUCTIONS FOR ${name}` },
  './tools': { toolOn: (name) => toolsOn.has(name) },
  './workspace': {
    projectWorkspace: () => workspace,
    absolutePath: (key, p) => `/app/${key.replace(':', '/')}${p ? `/${p}` : ''}`,
  },
});

const titles = (sections) => sections.flatMap((s) => s.data.map((o) => o.title));

// ---- typing ----------------------------------------------------------------------------------

test('finds the "@" or "/" being typed before the cursor', () => {
  assert.deepEqual(mentions.mentionTrigger('@Morn', 5), { char: '@', start: 0, query: 'Morn' });
  assert.deepEqual(mentions.mentionTrigger('look at @reports/mo', 19), { char: '@', start: 8, query: 'reports/mo' });
  assert.deepEqual(mentions.mentionTrigger('/pl', 3), { char: '/', start: 0, query: 'pl' });
  // Spaces may be part of a name ("@Morning standup").
  assert.deepEqual(mentions.mentionTrigger('@Morning st', 11), { char: '@', start: 0, query: 'Morning st' });
});

test('ignores email addresses, "and/or", other lines and text past the cursor', () => {
  assert.equal(mentions.mentionTrigger('mail me at a@b', 14), null);
  assert.equal(mentions.mentionTrigger('this and/or that', 11), null);
  assert.equal(mentions.mentionTrigger('@a\nb', 4), null);
  assert.equal(mentions.mentionTrigger('hi @there', 2), null);
});

test('"@" alone shows what is right there; "@Morn" whatever starts with morn, case aside', () => {
  const all = mentions.atSections('current', false);
  assert.deepEqual(
    all.map((s) => s.title),
    ['Plugins', 'Skills', 'Workspace', 'Library', 'Chats']
  );
  // Not what is in folders, nor the Library's files: those are gone into, or typed for.
  assert.deepEqual(titles(mentions.filterSections(all, '')), [
    'Gmail',
    'pdf-tools',
    'reports',
    'notes.md',
    'doom',
    'Library',
    'Morning standup',
    'Trip ideas',
  ]);
  // Temporary chats can't be read from other chats, so they aren't offered.
  assert.deepEqual(titles(mentions.filterSections(all, 'Morn')), ['Morning brief.pdf', 'Morning standup']);
  assert.deepEqual(titles(mentions.filterSections(all, 'MORN')), ['Morning brief.pdf', 'Morning standup']);
  // A file matches by its name or by its path.
  assert.deepEqual(titles(mentions.filterSections(all, 'reports/m')), ['Morning brief.pdf']);
  assert.deepEqual(mentions.filterSections(all, 'zzz'), []);
  // A Library file turns up by its name, mentioned as the Library's.
  const found = mentions.filterSections(all, 'itin').flatMap((s) => s.data);
  assert.deepEqual(found.map((o) => o.label), ['library/Trip ideas/plans/Itinerary.pdf']);
});

test('folders, chats and the Library can be gone into', () => {
  const all = mentions.atSections('current', false).flatMap((s) => s.data);
  const enter = (title) => all.find((o) => o.title === title)?.enter;
  assert.equal(enter('reports'), 'reports/');
  assert.equal(enter('Library'), 'library/');
  assert.equal(enter('Trip ideas'), 'Trip ideas/');
  assert.equal(enter('notes.md'), undefined);

  const inside = (scope, query = '') => mentions.filterSections(mentions.atScope('current', false, scope), query).flatMap((s) => s.data);
  assert.deepEqual(inside('reports/').map((o) => o.label), ['reports/Morning brief.pdf']);
  // The Library: a folder for each chat its files came from, then those files.
  assert.deepEqual(inside('library/').map((o) => o.label), ['library/Trip ideas/']);
  assert.deepEqual(
    inside('library/trip ideas/').map((o) => o.label),
    ['library/Trip ideas/plans/', 'library/Trip ideas/Budget.xlsx', 'library/Trip ideas/IMG_1.jpg']
  );
  assert.deepEqual(inside('library/Trip ideas/plans/').map((o) => o.title), ['Itinerary.pdf']);
  // An upload that's no longer in its workspace can't be read there: picked, a copy goes along.
  const shelf = inside('library/Trip ideas/');
  assert.equal(shelf.find((o) => o.title === 'Budget.xlsx').attach, true);
  assert.equal(shelf.find((o) => o.title === 'IMG_1.jpg').attach, undefined);
  // Another chat's workspace.
  assert.deepEqual(inside('Trip ideas/').map((o) => o.label), ['Trip ideas/plans/', 'Trip ideas/photo.jpg']);
  assert.deepEqual(inside('Trip ideas/plans/').map((o) => o.label), ['Trip ideas/plans/Itinerary.pdf', 'Trip ideas/plans/day 1.md']);
  // Typing inside filters what's there and further in.
  assert.deepEqual(inside('Trip ideas/', 'day').map((o) => o.label), ['Trip ideas/plans/day 1.md']);
  assert.deepEqual(inside('library/', 'budget').map((o) => o.label), ['library/Trip ideas/Budget.xlsx']);
  // What isn't a folder can't be gone into.
  assert.equal(mentions.atScope('current', false, 'notes.md/'), null);
  assert.equal(mentions.atScope('current', false, 'nowhere/'), null);
  assert.equal(mentions.atScope('current', false, 'Trip ideas/photo.jpg/'), null);
  assert.equal(mentions.atScope('current', true, 'library/'), null);
  assert.deepEqual(mentions.splitQuery('Trip ideas/pl'), { scope: 'Trip ideas/', leaf: 'pl' });
  assert.deepEqual(mentions.splitQuery('Trip'), { scope: '', leaf: 'Trip' });
});

test('remote chats offer only Library files, which go along as copies', () => {
  const sections = mentions.atSections('current', true);
  assert.deepEqual(sections.map((s) => s.title), ['Library']);
  assert.deepEqual(sections[0].data.map((o) => [o.label, o.attach]), [
    ['Itinerary.pdf', true],
    ['Budget.xlsx', true],
    ['IMG_1.jpg', true],
  ]);
});

test('a command picked anywhere goes to the front, the cursor staying where the typing was', () => {
  const place = (text, start, end, name) => mentions.placeCommand(text, start, end, name);
  // Typed at the start, as before.
  assert.deepEqual(place('/pl', 0, 3, 'plan'), { text: '/plan ', cursor: 6 });
  assert.deepEqual(place('/pl rest', 0, 3, 'plan'), { text: '/plan rest', cursor: 6 });
  // Typed further in: what was typed goes, the command leads, and no double space is left.
  assert.deepEqual(place('hi /pl', 3, 6, 'plan'), { text: '/plan hi ', cursor: 9 });
  assert.deepEqual(place('hi /pl there', 3, 6, 'plan'), { text: '/plan hi there', cursor: 9 });
  assert.deepEqual(place('  hi /pl', 5, 8, 'plan'), { text: '/plan hi ', cursor: 9 });
  // A command already at the front gives way; a word that only looks like one stays.
  assert.deepEqual(place('/goal do x /pl', 11, 14, 'plan'), { text: '/plan do x ', cursor: 11 });
  assert.deepEqual(place('/goal rest', 0, 0, 'plan'), { text: '/plan rest', cursor: 6 });
  assert.deepEqual(place('/usr/bin is /pl', 12, 15, 'plan'), { text: '/plan /usr/bin is ', cursor: 18 });
  // Picked from the Plugins list, with nothing typed for it.
  assert.deepEqual(place('hello world', 5, 5, 'plan'), { text: '/plan hello world', cursor: 11 });
  assert.deepEqual(place('', 0, 0, 'goal'), { text: '/goal ', cursor: 6 });
});

test('"/" offers commands; plugins and skills come with "@"', () => {
  assert.deepEqual(titles(mentions.slashSections(true)), ['/goal', '/plan', '/model', '/compact', '/btw', '/megaswarm']);
  assert.deepEqual(mentions.slashSections(false), []);
  assert.deepEqual(titles(mentions.filterSections(mentions.slashSections(true), 'G')), ['/goal']);
  assert.deepEqual(titles(mentions.filterSections(mentions.atSections('current', false), 'gm')), ['Gmail']);
  assert.deepEqual(titles(mentions.filterSections(mentions.atSections('current', false), 'pdf')), ['pdf-tools']);
  assert.deepEqual(titles(mentions.browseSections()), ['Gmail', 'pdf-tools', '/goal', '/plan', '/model', '/compact', '/btw', '/megaswarm']);
  assert.equal(mentions.atStart('  /plan', 2), true);
  assert.equal(mentions.atStart('do /plan', 3), false);
});

// ---- sending ---------------------------------------------------------------------------------

test('resolves mentions in a sent message for the model', () => {
  const note = mentions.resolveMentions('current', 'Summarise @reports/Morning brief.pdf and compare with @Morning standup.').context;
  assert.match(note, /@reports\/Morning brief\.pdf: the file "reports\/Morning brief\.pdf" in the workspace/);
  assert.match(note, /@Morning standup: the earlier chat "Morning standup" \(chat_id standup\)\. Read it with read_chat/);
  assert.match(mentions.resolveMentions('current', 'what is in @reports/').context, /the folder "reports\/" in the workspace/);
  assert.match(mentions.resolveMentions('current', 'what is in @reports?').context, /the folder "reports\/"/);
});

test('picks the longest name a mention could be', () => {
  // "@reports" is a folder too, but the file is the longer match.
  const note = mentions.resolveMentions('current', '@reports/Morning brief.pdf').context;
  assert.doesNotMatch(note, /folder/);
});

test('resolves skills and plugins after "@"', () => {
  assert.match(mentions.resolveMentions('current', '@pdf-tools merge these').context, /@pdf-tools: use the skill "pdf-tools"\. Load it with skill_view/);
  assert.match(mentions.resolveMentions('current', '@gmail find receipts').context, /@gmail: use Gmail for this/);
  assert.equal(mentions.resolveMentions('current', '/Gmail find receipts').context, undefined);
  assert.equal(mentions.resolveMentions('current', '/pdf-tools merge these').context, undefined);
});

test('inlines chats and skills when there is no tool to read them with', () => {
  toolsOn.clear();
  try {
    assert.match(mentions.resolveMentions('current', '@Trip ideas').context, /<chat>\nTRANSCRIPT OF trip\n<\/chat>/);
    assert.match(mentions.resolveMentions('current', '@pdf-tools').context, /<skill name="pdf-tools">\nINSTRUCTIONS FOR pdf-tools/);
  } finally {
    toolsOn.add('read_chat').add('skill_view');
  }
});

test('leaves messages without mentions alone', () => {
  assert.equal(mentions.resolveMentions('current', 'mail a@b.com about and/or').context, undefined);
  assert.equal(mentions.resolveMentions('current', '@nobody here').context, undefined);
  assert.equal(mentions.resolveMentions('current', '@Morning standupish').context, undefined);
});

test('lists the mentions as written, for coloring', () => {
  assert.deepEqual(
    mentions.resolveMentions('current', '/compact merge @reports/ and @notes.md with @PDF-tools').mentions,
    ['@reports/', '@notes.md', '@PDF-tools']
  );
  assert.deepEqual(mentions.resolveMentions('current', '/goal Ship it').mentions, ['/goal']);
  assert.deepEqual(mentions.resolveMentions('current', 'nothing here').mentions, []);
  // A file sent with the message can be named too.
  const sent = mentions.resolveMentions('current', 'read @Itinerary.pdf', ['Itinerary.pdf']);
  assert.deepEqual(sent.mentions, ['@Itinerary.pdf']);
  assert.match(sent.context, /the file "Itinerary\.pdf" attached to this message/);
});

test('cuts text into plain runs and mentions', () => {
  const labels = mentions.mentionLabels('current', false);
  const spans = (text) => mentions.mentionSpans(text, labels).map((s) => (s.mention ? `[${s.text}]` : s.text)).join('');
  assert.equal(spans('/goal sort @reports/Morning brief.pdf, then @gmail it'), '[/goal] sort [@reports/Morning brief.pdf], then [@gmail] it');
  assert.equal(spans('then /gmail it'), 'then /gmail it');
  assert.equal(spans('see @Morning standup.'), 'see [@Morning standup].');
  assert.equal(spans('see @reports and @reports/'), 'see [@reports] and [@reports/]');
  // Commands only count at the start; unknown names and emails stay plain.
  assert.equal(spans('do /goal now'), 'do /goal now');
  assert.equal(spans('@nobody mail a@b.com'), '@nobody mail a@b.com');
  // A sent message colors what it was found to have.
  assert.equal(
    mentions.mentionSpans('/goal fix @notes.md', mentions.sentLabels(['@notes.md', '/goal'])).filter((s) => s.mention).map((s) => s.text).join('|'),
    '/goal|@notes.md'
  );
});

test('a file or folder from the Files tab is mentioned by its place', () => {
  const at = (workspace, path, folder = false) => mentions.mentionFor('current', { workspace, path, folder });
  assert.equal(at('chat:current', 'reports', true), 'reports/');
  assert.equal(at('chat:current', 'notes.md'), 'notes.md');
  assert.equal(at('chat:trip', 'plans', true), 'Trip ideas/plans/');
  assert.equal(at('chat:trip', 'plans/Itinerary.pdf'), 'Trip ideas/plans/Itinerary.pdf');
  // A chat this one can't read (temporary): none.
  assert.equal(at('chat:temp', 'x.md'), null);
});

test('another chat\'s files and the Library\'s can be read, not changed', () => {
  const read = (text, attached) => mentions.resolveMentions('current', text, attached);
  const file = read('compare @Trip ideas/plans/Itinerary.pdf with @notes.md');
  assert.deepEqual(file.mentions, ['@Trip ideas/plans/Itinerary.pdf', '@notes.md']);
  assert.match(
    file.context,
    /@Trip ideas\/plans\/Itinerary\.pdf: the file "plans\/Itinerary\.pdf" in the workspace of the chat "Trip ideas"\. You may read it, but not change it, at "\/app\/chat\/trip\/plans\/Itinerary\.pdf"\./
  );
  assert.deepEqual(file.grants, [{ workspace: 'chat:trip', path: 'plans/Itinerary.pdf', folder: false }]);

  const folder = read('what is in @Trip ideas/plans/ and @Trip ideas/?');
  assert.deepEqual(folder.mentions, ['@Trip ideas/plans/', '@Trip ideas/']);
  assert.match(folder.context, /under "\/app\/chat\/trip\/plans\/"/);
  assert.match(folder.context, /@Trip ideas\/: the workspace of the chat "Trip ideas"\. You may read what is in it/);
  assert.deepEqual(folder.grants, [
    { workspace: 'chat:trip', path: 'plans', folder: true },
    { workspace: 'chat:trip', path: '', folder: true },
  ]);

  // A chat on its own is still the chat, read with read_chat.
  assert.deepEqual(read('see @Trip ideas').grants, []);

  const library = read('use @library/Trip ideas/plans/Itinerary.pdf');
  assert.match(library.context, /the file "plans\/Itinerary\.pdf" from the Library \(from the chat "Trip ideas"\)\. You may read it, but not change it, at "\/app\/chat\/trip\/plans\/Itinerary\.pdf"/);
  assert.deepEqual(library.grants, [{ workspace: 'chat:trip', path: 'plans/Itinerary.pdf', folder: false }]);
  // An upload read where its chat keeps its copy; one with no copy left came attached.
  assert.deepEqual(read('@library/Trip ideas/IMG_1.jpg').grants, [{ workspace: 'chat:trip', path: 'photo.jpg', folder: false }]);
  const sent = read('@library/Trip ideas/Budget.xlsx', ['Budget.xlsx']);
  assert.match(sent.context, /"Budget\.xlsx", attached to this message/);
  assert.deepEqual(sent.grants, []);

  const shelf = read('look through @library/Trip ideas/ please');
  assert.deepEqual(shelf.mentions, ['@library/Trip ideas/']);
  assert.match(shelf.context, /the files in the Library from the chat "Trip ideas"\. You may read these, but not change them:\n {2}- "\/app\/chat\/trip\/plans\/Itinerary\.pdf"/);
  assert.equal(shelf.grants.length, 2);
});

test('colors other chats\' and the Library\'s files as mentions', () => {
  const labels = mentions.mentionLabels('current', false);
  const spans = (text) => mentions.mentionSpans(text, labels).map((s) => (s.mention ? `[${s.text}]` : s.text)).join('');
  assert.equal(spans('@Trip ideas/plans/day 1.md please'), '[@Trip ideas/plans/day 1.md] please');
  assert.equal(spans('@trip ideas/plans/, then'), '[@trip ideas/plans/], then');
  assert.equal(spans('@library/Trip ideas/plans/ ok'), '[@library/Trip ideas/plans/] ok');
  assert.equal(spans('@library/ and @library'), '[@library/] and [@library]');
  assert.equal(spans('@Trip ideas/nothing'), '@Trip ideas/nothing');
});

test('a path the "@" list leaves out still counts when it is there on disk', () => {
  const labels = mentions.mentionLabels('current', false);
  const spans = (text) => mentions.mentionSpans(text, labels).map((s) => (s.mention ? `[${s.text}]` : s.text)).join('');
  // The whole of it, not just the listed folder it starts with.
  assert.equal(spans('@doom/.dev/ '), '[@doom/.dev/] ');
  assert.equal(spans('look in @doom/.dev, then'), 'look in [@doom/.dev], then');
  assert.equal(spans('@doom/.dev/run config.json please'), '[@doom/.dev/run config.json] please');
  // A long message after it doesn't hide it; what isn't there stays plain.
  assert.equal(spans(`@notes.md ${'and more words '.repeat(30)}`).startsWith('[@notes.md] and'), true);
  // Only as far as what's there (a "." may end a mention, as at the end of a sentence).
  assert.equal(spans('@doom/.devx'), '[@doom/].devx');
  assert.equal(spans('@doom/.nothing/'), '[@doom/].nothing/');
  assert.equal(spans('@nowhere/.dev/'), '@nowhere/.dev/');
  // A file isn't a folder.
  assert.equal(spans('@notes.md/'), '@notes.md/');
  // And the model is told what it is.
  const sent = mentions.resolveMentions('current', 'check @doom/.dev/ and @doom/.dev/run config.json');
  assert.deepEqual(sent.mentions, ['@doom/.dev/', '@doom/.dev/run config.json']);
  assert.match(sent.context, /@doom\/\.dev\/: the folder "doom\/\.dev\/" in the workspace/);
  assert.match(sent.context, /the file "doom\/\.dev\/run config\.json" in the workspace/);
});

test('a chat in a project with its own memory can be mentioned, and then read', () => {
  const benchmarks = { id: 'bench', name: 'Model Benchmarks', memory: 'project' };
  Object.assign(projects, { solo: benchmarks, twin: benchmarks });
  Object.assign(conversations, {
    solo: { id: 'solo', title: 'Orchestrator-Only-Minecraft', messages: [{}], updatedAt: 9 },
    twin: { id: 'twin', title: 'Trip ideas', messages: [{}], updatedAt: 10 },
  });
  try {
    const hit = mentions.filterSections(mentions.atSections('current', false), 'orch').flatMap((s) => s.data);
    assert.deepEqual(hit.map((o) => o.title), ['Orchestrator-Only-Minecraft']);
    assert.match(hit[0].subtitle, /^Model Benchmarks · /);
    const sent = mentions.resolveMentions('current', 'compare @Orchestrator-Only-Minecraft');
    assert.match(sent.context, /chat_id solo\)\. Read it with read_chat/);
    assert.deepEqual(sent.chats, ['solo']);
    // Of two chats with one name, the one within reach; that needs nothing extra to be read.
    const near = mentions.resolveMentions('current', '@Trip ideas');
    assert.match(near.context, /chat_id trip\)/);
    assert.equal(near.chats, undefined);
    // The other way too, from inside the project.
    assert.deepEqual(mentions.resolveMentions('solo', '@Morning standup').chats, ['standup']);
  } finally {
    for (const id of ['solo', 'twin']) {
      delete projects[id];
      delete conversations[id];
    }
  }
});

test('adds the /goal instructions (plan mode brings its own with /plan)', () => {
  assert.equal(mentions.resolveMentions('current', '/plan rename the files').context, undefined);
  assert.deepEqual(mentions.resolveMentions('current', '/plan rename the files').mentions, ['/plan']);
  assert.match(mentions.resolveMentions('current', '/goal Get every test passing').context, /The user set a goal for this chat: "Get every test passing"/);
});

test('/study comes with the Study plugin, which it stands in for', () => {
  const plugins0 = plugins.slice();
  plugins.push({ id: 'study', title: 'Study', summary: 'Tutoring' });
  try {
    assert.equal(commands.studyCommand('/study fractions'), null);
    assert.ok(!titles(mentions.slashSections(true)).includes('/study'));
    studyAdded = true;
    const offered = titles(mentions.browseSections());
    assert.ok(offered.includes('/study'));
    assert.ok(!offered.includes('Study'), 'the plugin itself is not offered next to its command');
    assert.deepEqual(commands.studyCommand('/study fractions'), { start: 'fractions' });
    assert.deepEqual(commands.studyCommand('/Study'), { start: '' });
    assert.deepEqual(commands.studyCommand('/study off'), { exit: true });
    assert.equal(commands.studyCommand('let us /study'), null);
    assert.equal(commands.studyControl('/study'), true);
    assert.equal(commands.studyControl('/study exit'), true);
    assert.equal(commands.studyControl('/study photosynthesis'), false);
    const resolved = mentions.resolveMentions('current', '/study the Krebs cycle');
    assert.match(resolved.context, /^\[\/study: Study mode is on for this chat/);
    assert.deepEqual(resolved.mentions, ['/study']);
  } finally {
    studyAdded = false;
    plugins.splice(0, plugins.length, ...plugins0);
  }
});

// ---- commands --------------------------------------------------------------------------------

test('reads /goal', () => {
  assert.deepEqual(commands.goalCommand('/goal Ship v2'), { goal: 'Ship v2' });
  assert.deepEqual(commands.goalCommand('/GOAL  Ship v2 '), { goal: 'Ship v2' });
  assert.deepEqual(commands.goalCommand('/goal'), { status: true });
  assert.deepEqual(commands.goalCommand('/goal clear'), { clear: true });
  assert.deepEqual(commands.goalCommand('/goal Stop'), { clear: true });
  assert.deepEqual(commands.goalCommand('/goal pause'), { pause: true });
  assert.deepEqual(commands.goalCommand('/goal Resume'), { resume: true });
  // Only the bare word counts; a goal that happens to start with one is still a goal.
  assert.deepEqual(commands.goalCommand('/goal pause the music when I leave'), { goal: 'pause the music when I leave' });
  assert.equal(commands.goalControl('/goal clear'), true);
  assert.equal(commands.goalControl('/goal'), true);
  assert.equal(commands.goalControl('/goal ship it'), false);
  assert.equal(commands.goalCommand('/goals are nice'), null);
  assert.equal(commands.goalCommand('my /goal x'), null);
  // Quotes picked from the chat go ahead of the text.
  assert.deepEqual(commands.goalCommand('> some reply\n\n/goal Fix it'), { goal: 'Fix it' });
});

test('plan mode tells looking from changing', { skip: false }, () => {
  for (const name of ['write_file', 'edit_file', 'delete_path', 'run_python', 'run_shell', 'phone_tap', 'gmail_send', 'skill_manage', 'goal_start', 'goal_edit', 'goal_delete', 'goal_done']) {
    assert.equal(commands.changesThings(name), true, name);
  }
  for (const name of ['read_file', 'list_files', 'web_search', 'phone_screen', 'gmail_search', 'skill_view', 'ask_user', 'todo_write', 'exit_plan_mode']) {
    assert.equal(commands.changesThings(name), false, name);
  }
});

test('typing filters the same snapshot without rescanning the workspace or probing partial paths', () => {
  const { entries, kindAt } = workspace;
  const snapshot = mentions.atSections('current', false);
  workspace.entries = workspace.kindAt = () => assert.fail('unexpected filesystem access');
  try {
    const slash = mentions.mentionLabels('current', false, [], false);
    assert.equal(mentions.mentionSpans('/goal', slash)[0].mention, true);
    const labels = mentions.mentionLabels('current', false, snapshot);
    for (const q of ['n', 'no', 'not', 'notes.m', 'notes.md', 'notes.mdz', 'notes.md']) {
      const hits = titles(mentions.filterSections(snapshot, q));
      assert.deepEqual(hits, q.endsWith('z') ? [] : ['notes.md']);
      assert.equal(mentions.mentionSpans('@' + q, labels, false)[0].mention, q === 'notes.md');
    }
  } finally {
    Object.assign(workspace, { entries, kindAt });
  }
});

test('filter stops at the section limit but narrowing can find later results', () => {
  let reads = 0;
  const data = Array.from({ length: 2500 }, (_, i) => ({ title: `file${i}`, get match() { reads++; return [this.title]; } }));
  const pool = [{ title: 'Workspace', data }];
  assert.equal(titles(mentions.filterSections(pool, 'f')).length, 200);
  assert.equal(reads, 200);
  assert.deepEqual(titles(mentions.filterSections(pool, 'File2499')), ['file2499']);
});
