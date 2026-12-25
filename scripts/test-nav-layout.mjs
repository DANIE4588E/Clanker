// The tab bar, sidebar and More page: what's kept, moved and hit (src/lib/navLayout.ts).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const { outputText } = ts.transpileModule(readFileSync(new URL('../src/lib/navLayout.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const mod = { exports: {} };
new Function('module', 'exports', outputText)(mod, mod.exports);
const { arrangementOf, BAR_HEIGHT, barFull, centreOf, cleanOrder, cleanSidebar, cleanTabs, DEFAULT_SIDEBAR, DEFAULT_TABS, FEATURE_IDS, GRID, MAX_TABS, move, placeAt, reorder, spotAt, tileWidth } = mod.exports;

const start = () => arrangementOf(DEFAULT_TABS, [...FEATURE_IDS]);
const g = { width: 400, height: 800, bar: BAR_HEIGHT + 20, grid: 100 };

test('by default the bar is Home, Agent, Projects and More, and the rest is on the More page', () => {
  assert.deepEqual(start(), { tabs: ['home', 'agent', 'projects', 'more'], more: ['schedules', 'workflows', 'library', 'skills', 'plugins', 'usage'] });
});

test('a saved layout keeps what it knows, and never loses Home or More', () => {
  assert.deepEqual(cleanTabs(undefined), DEFAULT_TABS);
  assert.deepEqual(cleanTabs(['library', 'gone', 'library']), ['home', 'library', 'more']);
  assert.deepEqual(cleanTabs([]), ['home', 'more']);
  const crowded = cleanTabs(['home', ...FEATURE_IDS, 'more']);
  assert.equal(crowded.length, MAX_TABS);
  assert.ok(crowded.includes('home') && crowded.includes('more'));
  assert.deepEqual(cleanSidebar(null), DEFAULT_SIDEBAR);
  assert.deepEqual(cleanSidebar([]), [], 'an emptied sidebar stays empty');
  assert.deepEqual(cleanOrder(['usage', 'x']).slice(0, 2), ['usage', 'agent']);
  assert.equal(cleanOrder(['usage']).length, FEATURE_IDS.length);
});

test('dragging moves a feature between the bar and the page, and along each', () => {
  const pinned = move(start(), 'library', { zone: 'tabs', index: 1 });
  assert.deepEqual(pinned.tabs, ['home', 'library', 'agent', 'projects', 'more']);
  assert.ok(!pinned.more.includes('library'));
  const back = move(pinned, 'agent', { zone: 'more', index: 0 });
  assert.deepEqual(back.tabs, ['home', 'library', 'projects', 'more']);
  assert.equal(back.more[0], 'agent');
  assert.deepEqual(move(start(), 'more', { zone: 'tabs', index: 0 }).tabs, ['more', 'home', 'agent', 'projects']);
});

test('Home and More stay on the bar, and a full bar takes no more', () => {
  const at = start();
  assert.equal(move(at, 'home', { zone: 'more', index: 0 }), at);
  assert.equal(move(at, 'more', { zone: 'more', index: 0 }), at);
  const full = ['library', 'skills'].reduce((a, id) => move(a, id, { zone: 'tabs', index: 1 }), at);
  assert.equal(full.tabs.length, MAX_TABS);
  assert.ok(barFull(full.tabs, 'usage') && !barFull(full.tabs, 'library'));
  assert.equal(move(full, 'usage', { zone: 'tabs', index: 0 }), full);
  assert.notDeepEqual(move(full, 'library', { zone: 'tabs', index: 4 }).tabs, full.tabs, 'its own tabs still move');
});

test('rearranging the page leaves the ones it does not show in place', () => {
  const order = reorder([...FEATURE_IDS], ['usage', 'schedules', 'workflows', 'library', 'skills', 'plugins']);
  assert.deepEqual(order, ['agent', 'projects', 'usage', 'schedules', 'workflows', 'library', 'skills', 'plugins']);
});

test('a finger finds the tile or tab under it, and nothing in the gaps', () => {
  const at = start();
  const w = tileWidth(g.width);
  assert.equal(spotAt(GRID.side + 5, 105, g, at).id, 'schedules');
  assert.equal(spotAt(GRID.side + w + GRID.gap + 5, 105, g, at).id, 'workflows');
  assert.equal(spotAt(GRID.side + 5, 100 + GRID.tile + GRID.gap + 5, g, at).id, 'library');
  assert.equal(spotAt(GRID.side + w + 5, 105, g, at), null);
  assert.equal(spotAt(GRID.side + 5, 100 + GRID.tile + 5, g, at), null);
  assert.equal(spotAt(30, 760, g, at).id, 'home');
  assert.equal(spotAt(370, 760, g, at).id, 'more');
});

test('a dropped one settles in the middle of its own place', () => {
  const at = start();
  for (const id of [...at.tabs, ...at.more]) {
    const { x, y } = centreOf(id, g, at);
    assert.equal(spotAt(x, y, g, at)?.id, id);
  }
});

test('where a drag is over: the bar near the foot, a tile elsewhere, only the bar on other pages', () => {
  const at = start();
  assert.deepEqual(placeAt(30, 760, g, at, 'library'), { zone: 'tabs', index: 0 });
  assert.deepEqual(placeAt(399, 760, g, at, 'library'), { zone: 'tabs', index: 4 });
  assert.deepEqual(placeAt(399, 760, g, at, 'agent'), { zone: 'tabs', index: 3 });
  assert.deepEqual(placeAt(300, 110, g, at, 'library'), { zone: 'more', index: 1 });
  assert.deepEqual(placeAt(300, 690, g, at, 'library'), { zone: 'more', index: 5 }, 'past the last tile is the last place');
  assert.equal(placeAt(300, 110, { ...g, grid: undefined }, at, 'agent').zone, 'tabs');
});
