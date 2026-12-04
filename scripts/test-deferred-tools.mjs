import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(path.join(root, 'package.json'));
const ts = require('typescript');

function load(file) {
  const code = ts.transpileModule(readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports){${code}\n})`, { filename: file })(
    (name) => {
      throw new Error(`unexpected import ${name} from ${file}`);
    },
    module,
    module.exports
  );
  return module.exports;
}

const d = load('src/lib/tools/deferred.ts');

const schema = (props = {}) => ({ type: 'object', properties: props });
const TOOLS = [
  { name: 'notion_search', group: 'Notion', description: 'Search pages and databases in the workspace. Returns titles and ids.', parameters: schema({ query: { type: 'string' } }) },
  { name: 'notion_create-pages', group: 'Notion', description: 'Create one or more pages. Content is Notion-flavoured Markdown.', parameters: schema({ title: { type: 'string' } }) },
  { name: 'todoist_add_tasks', group: 'Todoist', description: 'Add tasks to a project, section or parent task.', parameters: schema({ content: { type: 'string' } }) },
  { name: 'todoist_find_tasks', group: 'Todoist', description: 'Find active tasks by text, project or label. Searches page titles too.', parameters: schema() },
];

test('the catalog lists every tool by app with the first sentence of its description', () => {
  const text = d.catalogText(TOOLS);
  assert.equal(
    text,
    [
      'Notion (2):',
      '- notion_search: Search pages and databases in the workspace.',
      '- notion_create-pages: Create one or more pages.',
      'Todoist (2):',
      '- todoist_add_tasks: Add tasks to a project, section or parent task.',
      '- todoist_find_tasks: Find active tasks by text, project or label.',
    ].join('\n')
  );
  assert.equal(d.summaryOf('x'.repeat(300)).length, 100);
  assert.equal(d.summaryOf(''), '');
});

test('three tools stand in for the deferred ones, the catalog in tool_search', () => {
  const specs = d.deferralSpecs(TOOLS);
  assert.deepEqual(specs.map((s) => s.name), ['tool_search', 'tool_describe', 'tool_call']);
  assert.match(specs[0].description, /Tools loaded on demand:\nNotion \(2\):\n- notion_search/);
  const call = specs[2];
  assert.equal(call.parameters.properties.arguments.type, 'object');
  assert.deepEqual(call.parameters.required, ['name']);
  // Gemini can't describe an object of any shape, so it gets the arguments as JSON text.
  assert.equal(call.geminiParameters.properties.arguments.type, 'string');
  assert.equal(specs[0].geminiParameters, undefined);
  // The definitions stay small: that is the point.
  assert.ok(JSON.stringify(specs).length < 4000);
});

test('search ranks tools matching every word first, name matches above description ones', () => {
  const out = d.searchTools(TOOLS, ['notion create page']);
  const lines = out.split('\n');
  assert.equal(lines[0], '"notion create page":');
  assert.match(lines[1], /^- notion_create-pages \(Notion\): Create one or more pages\./);
  assert.match(out, /tool_describe/);

  // "page" is in two Notion descriptions and a Todoist one; the app's name lifts Notion's.
  const pages = d.searchTools(TOOLS, ['notion pages']).split('\n');
  assert.ok(pages[1].startsWith('- notion_'));
  assert.ok(pages[2].startsWith('- notion_'));
  assert.ok(!pages.some((l) => l.startsWith('- todoist_')));
});

test('search falls back to partial matches and says so, and reports misses', () => {
  const partial = d.searchTools(TOOLS, ['todoist calendar']);
  assert.match(partial, /"todoist calendar" \(no tool matches every word; closest first\):/);
  assert.match(partial, /todoist_add_tasks/);
  assert.match(d.searchTools(TOOLS, ['spotify']), /"spotify": no tools match/);
  assert.match(d.searchTools(TOOLS, ['  ']), /no words to search for/);
});

test('search runs every query and clamps the limit', () => {
  const out = d.searchTools(TOOLS, ['tasks', 'notion'], 1);
  assert.equal(out.split('\n').filter((l) => l.startsWith('- ')).length, 2);
  const many = d.searchTools(TOOLS, ['a'], 500);
  assert.ok(many.split('\n').filter((l) => l.startsWith('- ')).length <= 20);
  assert.equal(d.searchTools(TOOLS, ['tasks'], 0).split('\n').filter((l) => l.startsWith('- ')).length, 2);
});

test('describe returns the full definitions and names the ones it could not find', () => {
  const out = d.describeTools(TOOLS, ['notion_search', 'nope', 'notion_search']);
  assert.equal(out.isError, undefined);
  const [first] = out.output.split('\n\n');
  assert.deepEqual(JSON.parse(first), { name: 'notion_search', description: TOOLS[0].description, parameters: TOOLS[0].parameters });
  assert.equal(out.output.split('\n\n').filter((p) => p.startsWith('{')).length, 1);
  assert.match(out.output, /No tool named nope/);

  const none = d.describeTools(TOOLS, ['nope']);
  assert.equal(none.isError, true);
  assert.equal(d.describeTools(TOOLS, []).isError, true);
});

test('a tool_call names its tool and arguments, in whatever shape the model sent', () => {
  assert.deepEqual(d.callTarget({ name: 'notion_search', arguments: { query: 'x' } }), { name: 'notion_search', input: { query: 'x' } });
  // Gemini sends the arguments as JSON text.
  assert.deepEqual(d.callTarget({ name: 'notion_search', arguments: '{"query":"x"}' }), { name: 'notion_search', input: { query: 'x' } });
  assert.deepEqual(d.callTarget({ name: ' notion_search ', arguments: '' }), { name: 'notion_search', input: {} });
  // Arguments left at the top level rather than wrapped.
  assert.deepEqual(d.callTarget({ name: 'notion_search', query: 'x' }), { name: 'notion_search', input: { query: 'x' } });
  assert.deepEqual(d.callTarget({ name: 'todoist_find_tasks' }), { name: 'todoist_find_tasks', input: {} });

  assert.ok('error' in d.callTarget({ arguments: {} }));
  assert.match(d.callTarget({ name: 'x', arguments: '{oops' }).error, /not valid JSON/);
  assert.match(d.callTarget({ name: 'x', arguments: [1] }).error, /must be an object/);
  assert.match(d.callTarget({ name: 'x', arguments: '3' }).error, /must be an object/);
});

test('queries and names are read however they were passed', () => {
  assert.deepEqual(d.queriesOf({ queries: ['a', '', 3, 'b'] }), ['a', 'b']);
  assert.deepEqual(d.queriesOf({ query: 'a' }), ['a']);
  assert.deepEqual(d.queriesOf({}), []);
  assert.deepEqual(d.namesOf({ names: [' a ', 'b'] }), ['a', 'b']);
  assert.deepEqual(d.namesOf({ names: 'a, b' }), ['a', 'b']);
  assert.deepEqual(d.namesOf({ name: 'a' }), ['a']);
});
