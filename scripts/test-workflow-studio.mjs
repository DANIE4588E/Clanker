// The workflow studio's pure helpers: layout, overlap detection, hit-testing, the block picker's
// filter, loop-body paths and step cloning. No React Native involved.
//   node --test scripts/test-workflow-studio.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const nodeRequire = createRequire(path.join(root, 'package.json'));
const ts = nodeRequire('typescript');

function load(file, stubs = {}) {
  const source = readFileSync(path.join(root, 'src/components/workflows', file), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  const require = (name) => {
    if (name in stubs) return stubs[name];
    throw new Error(`${file} imports ${name}, which the test doesn't stub`);
  };
  vm.runInThisContext(`(function(require,module,exports){${code}\n})`, { filename: file })(require, module, module.exports);
  return module.exports;
}

const model = load('model.ts');
const L = load('studio/layout.ts', { '../model': model });

const step = (id, kind = 'agent', extra = {}) => ({ id, title: id, kind, text: 'x', ...extra });

test('a wire’s bounds hold its whole path, lanes and curve handles included', () => {
  const plain = L.wire({ x: 0, y: 10 }, { x: 300, y: 200 }).d;
  assert.deepEqual(L.pathBounds(plain), { x0: 0, y0: 10, x1: 300, y1: 200 });
  // A wire going backwards bulges out past both of its ends.
  const back = L.pathBounds(L.wire({ x: 300, y: 0 }, { x: 0, y: 50 }).d);
  assert.ok(back.x0 < 0 && back.x1 > 300);
  // Routed around a block, it reaches the lane it takes.
  const { d } = L.routeWire({ x: 0, y: 100 }, { x: 1000, y: 100 }, [{ x: 400, y: 0, w: 200, h: 220 }]);
  assert.match(d, /H/);
  const b = L.pathBounds(d);
  assert.ok(b.y0 < 0 || b.y1 > 220);
  assert.ok(b.x0 === 0 && b.x1 === 1000);
});

test('layout puts each step one column past its inputs, with no overlaps', () => {
  const g = { steps: [step('a'), step('b'), step('c'), step('d', 'join')], edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'b', to: 'd' }, { from: 'c', to: 'd' }] };
  const pos = L.studioLayout(g);
  assert.ok(pos.get('b').x > pos.get('a').x);
  assert.equal(pos.get('b').x, pos.get('c').x);
  assert.ok(pos.get('d').x > pos.get('b').x);
  assert.notEqual(pos.get('b').y, pos.get('c').y);
  const laid = L.withLayout({ ...g, steps: g.steps.map((s) => ({ ...s, ...pos.get(s.id) })) });
  assert.equal(L.needsLayout(laid), false);
  // Start sits left of everything.
  assert.ok(L.startSpot(g, pos).x + L.START_W < pos.get('a').x);
});

test('a side branch gets its own lane and the main line runs straight', () => {
  const cond = (id) => step(id, 'condition', { condition: { left: 'a', op: 'set' } });
  const g = {
    steps: [step('parse'), step('changelog'), cond('buildq'), step('commit'), step('build'), step('push'), cond('blocked'), step('resolve'), step('done', 'join')],
    edges: [
      { from: 'parse', to: 'changelog' },
      { from: 'changelog', to: 'buildq' },
      { from: 'changelog', to: 'commit' },
      { from: 'buildq', to: 'build', when: 'true' },
      { from: 'buildq', to: 'done', when: 'false' },
      { from: 'commit', to: 'push' },
      { from: 'push', to: 'blocked' },
      { from: 'blocked', to: 'resolve', when: 'true' },
      { from: 'blocked', to: 'done', when: 'false' },
      { from: 'resolve', to: 'done' },
      { from: 'build', to: 'done' },
    ],
  };
  const pos = L.studioLayout(g);
  const y = (id) => pos.get(id).y;
  // The long chain is one straight lane.
  assert.ok(Math.abs(y('commit') - y('push')) <= 2 && Math.abs(y('push') - y('blocked')) <= 2, `main lane ${y('commit')}, ${y('push')}, ${y('blocked')}`);
  assert.ok(Math.abs(y('changelog') - y('commit')) <= 6);
  // The optional build sits in its own lane, clear of the push step in its column.
  assert.equal(pos.get('build').x, pos.get('push').x);
  assert.ok(y('build') + L.estHeight(g.steps[4]) < y('push'));
  assert.equal(L.needsLayout({ ...g, steps: g.steps.map((s) => ({ ...s, ...pos.get(s.id) })) }), false);
});

test('a wire with blocks in its way takes a clear lane; one with a clear path stays a curve', () => {
  const plain = L.routeWire({ x: 0, y: 0 }, { x: 400, y: 0 }, []);
  assert.equal(plain.d, L.wire({ x: 0, y: 0 }, { x: 400, y: 0 }).d);
  const routed = L.routeWire({ x: 0, y: 50 }, { x: 900, y: 50 }, [{ x: 300, y: 0, w: 280, h: 200 }]);
  assert.match(routed.d, / H /);
  const lane = Number(routed.d.split(' H ')[0].trim().split(' ').pop());
  assert.ok(lane < 0 || lane > 200, `lane ${lane} runs clear of the block`);
});

test('old small-card positions and missing positions are spread out', () => {
  const old = { steps: [step('a', 'agent', { x: 0, y: 0 }), step('b', 'agent', { x: 292, y: 0 })], edges: [] };
  assert.equal(L.needsLayout(old), true);
  assert.equal(L.needsLayout({ steps: [step('a')], edges: [] }), true);
  const fixed = L.withLayout(old);
  assert.equal(L.needsLayout(fixed), false);
  // Already-spread graphs are left exactly as they are.
  assert.equal(L.withLayout(fixed), fixed);
});

test('hitBlock finds the block under a point, topmost first', () => {
  const g = { steps: [step('a', 'agent', { x: 0, y: 0 }), step('b', 'agent', { x: 100, y: 0 })], edges: [] };
  assert.equal(L.hitBlock(g, { x: 150, y: 20 }, new Map())?.id, 'b');
  assert.equal(L.hitBlock(g, { x: 150, y: 20 }, new Map(), 'b')?.id, 'a');
  assert.equal(L.hitBlock(g, { x: 1000, y: 20 }, new Map()), null);
});

test('the picker filter matches names and blurbs, name prefixes first', () => {
  assert.deepEqual(L.filterKinds(''), model.STEP_KINDS);
  assert.equal(L.filterKinds('sh')[0], 'shell');
  assert.equal(L.filterKinds('py')[0], 'python');
  assert.ok(L.filterKinds('branch').includes('condition'));
  assert.deepEqual(L.filterKinds('zzz'), []);
});

test('loop paths read and replace nested graphs', () => {
  const inner = { steps: [step('i1')], edges: [] };
  const w = { id: 'w', name: 'W', slug: 'w', inputs: [], updatedAt: 1, steps: [step('l', 'loop', { loop: { limit: 2, graph: inner } })], edges: [] };
  assert.equal(L.graphAt(w, ['l']), inner);
  assert.equal(L.graphAt(w, ['missing']), null);
  const next = L.replaceAt(w, ['l'], { steps: [step('i1'), step('i2')], edges: [{ from: 'i1', to: 'i2' }] });
  assert.equal(next.steps[0].loop.graph.steps.length, 2);
  assert.equal(next.steps[0].loop.limit, 2);
  assert.equal(w.steps[0].loop.graph.steps.length, 1, 'the original is untouched');
});

test('cloning a loop gives its inner steps fresh ids and remaps their wires', () => {
  let n = 0;
  const id = () => `n${++n}`;
  const loop = step('l', 'loop', { loop: { limit: 2, graph: { steps: [step('i1'), step('i2')], edges: [{ from: 'i1', to: 'i2' }] } } });
  const copy = L.cloneStep(loop, id);
  const ids = copy.loop.graph.steps.map((s) => s.id);
  assert.ok(!ids.includes('i1') && !ids.includes('i2'));
  assert.deepEqual(copy.loop.graph.edges, [{ from: ids[0], to: ids[1] }]);
  assert.notEqual(copy.id, 'l');
});

test('new block titles count past the ones already there', () => {
  const g = { steps: [step('a', 'agent', { title: 'Agent 1' }), step('b', 'agent', { title: 'Agent 3' })], edges: [] };
  assert.equal(L.nextTitle(g, 'agent'), 'Agent 4');
  assert.equal(L.nextTitle(g, 'shell'), 'Shell 1');
});
