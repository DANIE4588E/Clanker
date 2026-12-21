// Workflow graphs: the validator, the runner, the data a step gets, and the step adapters — with a
// fake `execute` and fake tools, so no provider, no workspace and no React Native is involved.
//   node --test scripts/test-workflow-graph.mjs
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

/** Loads a TypeScript module from src/lib with its imports answered from `stubs`. */
function load(file, stubs = {}) {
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

const refs = load('workflows/refs.ts');
const data = load('workflows/data.ts');
const graph = load('workflows/graph.ts', { './refs': refs });
const { validateGraph, runGraph, isStopped, MAX_LOOP_LIMIT, MAX_EXECUTIONS } = graph;

// ---- Test helpers ----------------------------------------------------------------------------

const wf = (steps, edges = [], inputs = []) => ({ id: 'w1', name: 'Test', slug: 'test', inputs, updatedAt: 1, steps, edges });
const step = (id, kind, text, extra = {}) => ({ id, title: id[0].toUpperCase() + id.slice(1), kind, text, ...extra });
const agent = (id, text, extra) => step(id, 'agent', text ?? `do ${id}`, extra);
const skip = { status: 'skipped' };
const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const stop = () => {
      clearInterval(timer);
      reject(new Error('Stopped.'));
    };
    const timer = setInterval(() => {
      clearInterval(timer);
      resolve();
    }, ms);
    if (signal) signal.addEventListener('abort', stop, { once: true });
  });

/** Runs `w` and hands back the run's promise with every log event in order. */
function go(w, inputs = {}, opts = {}) {
  const logs = [];
  const run = runGraph(w, inputs, {
    signal: new AbortController().signal,
    parallel: 2,
    log: (e) => logs.push(e),
    execute: async () => ({ output: 'ok' }),
    ...opts,
  });
  return {
    run,
    logs,
    done: (s = 'done') => logs.filter((l) => l.status === s).map((l) => l.stepId),
    ran: () => logs.filter((l) => l.status === 'done').map((l) => l.stepId),
  };
}
const keys = (logs, status) => logs.filter((l) => l.status === status).map((l) => l.key);
const lastOf = (logs, key) => [...logs].reverse().find((l) => l.key === key && l.status !== 'running');

// ---- Validating -------------------------------------------------------------------------------

test('a real graph validates, and junk from a sync does not', () => {
  validateGraph(
    wf([agent('a'), agent('b', '{{steps.a.output}} and {{inputs.thing}}')], [{ from: 'a', to: 'b' }], [{ name: 'thing' }]),
  );
  assert.throws(() => validateGraph(null), /not an object/);
  assert.throws(() => validateGraph({ ...wf([agent('a')]), name: ' ' }), /needs a name/);
  assert.throws(() => validateGraph({ ...wf([agent('a')]), updatedAt: 'now' }), /updatedAt/);
  assert.throws(() => validateGraph({ ...wf([agent('a')]), inputs: 'x' }), /list of inputs/);
  assert.throws(() => validateGraph(wf([])), /no steps/);
  assert.throws(() => validateGraph(wf([agent('a'), agent('a')])), /two steps named "a"/);
  assert.throws(() => validateGraph(wf([{ id: 'a b', title: 'A', kind: 'agent', text: 'x' }])), /needs an id/);
  assert.throws(() => validateGraph(wf([{ id: 'a', kind: 'agent', text: 'x' }])), /needs a title/);
  assert.throws(() => validateGraph(wf([{ id: 'a', title: 'A', kind: 'magic' }])), /isn't one of/);
  assert.throws(() => validateGraph(wf([{ id: 'a', title: 'A', kind: 'agent' }])), /needs text/);
  assert.throws(() => validateGraph(wf([{ id: 'a', title: 'A', kind: 'join' }]), []), /join with nothing before it/);
  assert.throws(() => validateGraph(wf([agent('a')], 'nope')), /list of connections|list of edges/);
  assert.throws(() => validateGraph(wf([agent('a')], [null])), /connection 1 is not an object/);
  assert.throws(() => validateGraph(wf([agent('a')], [{ from: 'a', to: 'ghost' }])), /isn't a step/);
  assert.throws(() => validateGraph(wf([agent('a')], [{ from: 'a', to: 'a' }])), /connects to itself/);
  assert.throws(
    () =>
      validateGraph(
        wf(
          [agent('a'), agent('b')],
          [
            { from: 'a', to: 'b' },
            { from: 'a', to: 'b' },
          ],
        ),
      ),
    /twice/,
  );
});

test('cycles, branches and references are checked', () => {
  assert.throws(
    () =>
      validateGraph(
        wf(
          [agent('a'), agent('b')],
          [
            { from: 'a', to: 'b' },
            { from: 'b', to: 'a' },
          ],
        ),
      ),
    /cycle through/,
  );
  assert.throws(
    () =>
      validateGraph(
        wf(
          [agent('a'), agent('b'), agent('c')],
          [
            { from: 'a', to: 'b' },
            { from: 'b', to: 'c' },
            { from: 'c', to: 'b' },
          ],
        ),
      ),
    /cycle through/,
  );
  const cond = (id, right) => ({
    id,
    title: id,
    kind: 'condition',
    condition: { left: '{{inputs.v}}', op: 'set', ...(right ? { right } : {}) },
  });
  validateGraph(
    wf(
      [cond('c'), agent('yes'), agent('no')],
      [
        { from: 'c', to: 'yes', when: 'true' },
        { from: 'c', to: 'no', when: 'false' },
      ],
      [{ name: 'v' }],
    ),
  );
  assert.throws(
    () => validateGraph(wf([cond('c'), agent('yes')], [{ from: 'c', to: 'yes' }]), [{ name: 'v' }]),
    /needs when "true" or "false"/,
  );
  assert.throws(
    () =>
      validateGraph(
        wf(
          [cond('c'), agent('y'), agent('n')],
          [
            { from: 'c', to: 'y', when: 'true' },
            { from: 'c', to: 'n', when: 'true' },
          ],
        ),
        [{ name: 'v' }],
      ),
    /two "true" branches/,
  );
  assert.throws(() => validateGraph(wf([cond('c')], []), [{ name: 'v' }]), /condition with no branches/);
  assert.throws(() => validateGraph(wf([agent('a'), agent('b')], [{ from: 'a', to: 'b', when: 'true' }])), /not a condition/);
  assert.throws(
    () => validateGraph({ id: 'w', name: 'n', slug: 's', updatedAt: 1, inputs: [{ name: 'a b' }], steps: [agent('x')], edges: [] }),
    /needs a name of letters/,
  );
  assert.throws(
    () =>
      validateGraph({
        id: 'w',
        name: 'n',
        slug: 's',
        updatedAt: 1,
        inputs: [{ name: 'a' }, { name: 'a' }],
        steps: [agent('x')],
        edges: [],
      }),
    /Two inputs/,
  );
  assert.throws(() => validateGraph(wf([agent('a', '{{inputs.gone}}')], [], [{ name: 'thing' }])), /input "gone"/);
  assert.throws(() => validateGraph(wf([agent('a', '{{steps.ghost.output}}')])), /step "ghost"/);
  assert.throws(() => validateGraph(wf([agent('a', '{{loop.item}}')])), /only means something inside a loop/);
  assert.throws(() => validateGraph(wf([agent('a', '{{nonsense.thing}}')])), /which isn't inputs\.<name>/);
  // prompt always reaches a step, and exit codes can be compared.
  validateGraph(wf([agent('a', '{{inputs.prompt}}'), step('b', 'shell', 'echo hi', { exitCode: 0 })], [], []));
  validateGraph(
    wf(
      [
        { id: 'c', title: 'c', kind: 'condition', condition: { left: '{{steps.a.exitCode}}', op: 'equals', right: '0' } },
        agent('a'),
        agent('end'),
      ],
      [
        { from: 'a', to: 'c' },
        { from: 'c', to: 'end', when: 'true' },
      ],
    ),
  );
  assert.throws(
    () =>
      validateGraph(
        wf(
          [
            { id: 'c', title: 'c', kind: 'condition', condition: { left: '{{steps.a.exitCode}}', op: 'equals', right: '0' } },
            agent('end'),
          ],
          [{ from: 'c', to: 'end', when: 'true' }],
        ),
      ),
    /step "a"/,
  );
});

test('loops are bounded and nested ones checked', () => {
  const nested = { steps: [agent('inner', 'work on {{loop.item}} #{{loop.index}}')], edges: [] };
  assert.throws(() => validateGraph(wf([agent('p'), agent('l', '{{steps.p.output}}')])), /step "p"/);
  validateGraph(
    wf(
      [step('l', 'loop', undefined, { loop: { limit: 3, items: '{{steps.p.json.list}}', graph: nested } }), agent('p')],
      [{ from: 'p', to: 'l' }],
    ),
  );
  assert.throws(() => validateGraph(wf([step('l', 'loop', undefined, { loop: { limit: 0, graph: nested } })])), /between 1 and 50/);
  assert.throws(
    () => validateGraph(wf([step('l', 'loop', undefined, { loop: { limit: MAX_LOOP_LIMIT + 1, graph: nested } })])),
    /between 1 and 50/,
  );
  assert.throws(() => validateGraph(wf([step('l', 'loop', undefined, { loop: { limit: 2.5, graph: nested } })])), /between 1 and 50/);
  assert.throws(() => validateGraph(wf([step('l', 'loop', undefined, { loop: { limit: 2 } })])), /the steps to repeat/);
  assert.throws(
    () => validateGraph(wf([step('l', 'loop', undefined, { loop: { limit: 2, graph: { steps: [], edges: [] } } })])),
    /has no steps/,
  );
  // A nested step sees the steps around it, but a loop reference stops meaning something outside.
  assert.throws(
    () =>
      validateGraph(
        wf([
          step('l', 'loop', undefined, { loop: { limit: 2, graph: { steps: [agent('in', '{{steps.outside.output}}')], edges: [] } } }),
        ]),
      ),
    /step "outside"/,
  );
  validateGraph(
    wf(
      [
        agent('outside'),
        step('l', 'loop', undefined, {
          loop: {
            limit: 2,
            graph: {
              steps: [agent('in', '{{steps.outside.output}}'), agent('after', '{{steps.in.json.ok}}')],
              edges: [{ from: 'in', to: 'after' }],
            },
          },
        }),
      ],
      [{ from: 'outside', to: 'l' }],
    ),
  );
  // 50 inside 50 is 2 500 turns of its steps, not 100.
  const deep = (limit, inner) => ({ steps: [{ id: 'l', title: 'l', kind: 'loop', loop: { limit, graph: inner } }], edges: [] });
  assert.throws(
    () =>
      validateGraph(wf([step('l', 'loop', undefined, { loop: { limit: 50, graph: deep(50, { steps: [agent('a')], edges: [] }) } })])),
    new RegExp(`over the limit of ${MAX_EXECUTIONS}`),
  );
});

// ---- Running -------------------------------------------------------------------------------

test('steps run in order and are logged as they go', async () => {
  const ran = [];
  const w = wf(
    [agent('a'), agent('b', 'about {{inputs.thing}}'), agent('c', 'and {{steps.b.output}}')],
    [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
    ],
    [{ name: 'thing' }],
  );
  const r = go(
    w,
    { thing: 'the release' },
    {
      execute: async (s, context) => {
        ran.push([s.id, s.text]);
        return { output: `${s.id}:out`, json: { n: 1 }, exitCode: 0 };
      },
    },
  );
  await r.run;
  assert.deepEqual(
    ran.map(([id]) => id),
    ['a', 'b', 'c'],
  );
  assert.equal(ran[1][1], 'about the release'); // an agent's text is filled in
  assert.equal(ran[2][1], 'and b:out');
  assert.deepEqual(r.done(), ['a', 'b', 'c']);
  assert.deepEqual(keys(r.logs, 'done'), ['a', 'b', 'c']);
  assert.equal(lastOf(r.logs, 'b').output, 'b:out');
  assert.deepEqual(lastOf(r.logs, 'b').json, { n: 1 });
  assert.ok(r.logs.every((l) => l.startedAt && (l.status === 'running' || l.endedAt)));
});

test('scripts get their text as written, and the steps before them as data', async () => {
  const seen = [];
  const w = wf(
    [agent('a'), step('s', 'shell', 'echo {{inputs.raw}} {{steps.a.output}}'), step('p', 'python', 'print({{loop.item}})')],
    [
      { from: 'a', to: 's' },
      { from: 's', to: 'p' },
    ],
    [{ name: 'raw' }],
  );
  const r = go(
    w,
    { raw: 'x' },
    {
      execute: async (s, context) => {
        seen.push([s.id, s.text, structuredClone({ ...context, steps: { ...context.steps } })]);
        return { output: s.id === 'a' ? '{"list":[1,2]}' : 'done' };
      },
    },
  );
  await r.run;
  assert.equal(seen[1][1], 'echo {{inputs.raw}} {{steps.a.output}}'); // never interpolated
  assert.deepEqual(seen[1][2].inputs, { raw: 'x', prompt: '' });
  assert.deepEqual(seen[1][2].steps.a, { output: '{"list":[1,2]}' });
});

test('a condition runs one branch, the other settles as skipped, a join waits for both', async () => {
  const cond = { id: 'c', title: 'Version?', kind: 'condition', condition: { left: '{{inputs.version}}', op: 'set' } };
  const w = wf(
    [cond, agent('bump'), agent('changes'), { id: 'join', title: 'Both', kind: 'join' }, agent('push', '{{steps.changes.output}}')],
    [
      { from: 'c', to: 'bump', when: 'true' },
      { from: 'c', to: 'changes', when: 'false' },
      { from: 'bump', to: 'changes' },
      { from: 'changes', to: 'join' },
      { from: 'join', to: 'push' },
    ],
    [{ name: 'version' }],
  );
  const withVersion = go(w, { version: '1.2.3' }, { execute: async (s) => ({ output: `${s.id} done` }) });
  await withVersion.run;
  assert.deepEqual(withVersion.done(), ['c', 'bump', 'changes', 'join', 'push']);
  assert.deepEqual(keys(withVersion.logs, 'skipped'), []);

  const noVersion = go(w, { version: '' }, { execute: async (s) => ({ output: `${s.id} done` }) });
  await noVersion.run;
  assert.deepEqual(noVersion.done(), ['c', 'changes', 'join', 'push']);
  assert.deepEqual(keys(noVersion.logs, 'skipped'), ['bump']);

  // A branch that leads nowhere skips what comes after it, and the condition's own output reads true/false.
  const oneWay = wf(
    [cond, agent('yes'), agent('after')],
    [
      { from: 'c', to: 'yes', when: 'true' },
      { from: 'yes', to: 'after' },
    ],
    [{ name: 'version' }],
  );
  const r = go(oneWay, { version: '' }, { execute: async () => ({ output: 'x' }) });
  await r.run;
  assert.deepEqual([...r.done(), ...r.done('skipped')].sort(), ['after', 'c', 'yes'].sort());
  assert.equal(lastOf(r.logs, 'c').output, 'false');
});

test('a step left unwired from Start skips, with what only it leads to', async () => {
  const w = wf([agent('a'), agent('loose', 'x', { detached: true }), agent('after')], [{ from: 'loose', to: 'after' }]);
  const r = go(w);
  await r.run;
  assert.deepEqual(r.ran(), ['a']);
  assert.deepEqual(r.done('skipped').sort(), ['after', 'loose']);
  // With nothing wired from Start at all, the workflow is refused rather than doing nothing.
  assert.throws(() => validateGraph(wf([agent('loose', 'x', { detached: true })])), /nothing wired from its start/);
  assert.throws(() => validateGraph(wf([agent('ok'), agent('a', 'x', { detached: 'yes' })])), /detached as true or false/);
});

test('gt, lt, contains, equals and set read numbers and text', async () => {
  const cases = [
    ['{{inputs.a}}', 'gt', '5', { a: '7' }, true],
    ['{{inputs.a}}', 'gt', '5', { a: '4' }, false],
    ['{{inputs.a}}', 'lt', '{{inputs.b}}', { a: '3', b: '10' }, true],
    ['{{inputs.a}}', 'lt', '{{inputs.b}}', { a: 'abc', b: 'abd' }, true],
    ['{{inputs.a}}', 'equals', '2.0', { a: '2' }, true],
    ['{{inputs.a}}', 'contains', 'Beta', { a: '1.0-BETA.3' }, true],
    ['{{inputs.a}}', 'set', undefined, { a: '' }, false],
    ['{{inputs.a}}', 'set', undefined, { a: '0' }, true],
    ['{{steps.n.json.count}}', 'gt', '1', { n: null }, true],
  ];
  for (const [left, op, right, values, want] of cases) {
    const condition = { id: 'c', title: 'c', kind: 'condition', condition: { left, op, ...(right ? { right } : {}) } };
    // `n` produces the JSON the last case reads, so it runs before the condition.
    const w = wf(
      [agent('n', 'count'), condition, agent('yes'), agent('no')],
      [
        { from: 'n', to: 'c' },
        { from: 'c', to: 'yes', when: 'true' },
        { from: 'c', to: 'no', when: 'false' },
      ],
      [{ name: 'a' }, { name: 'b' }, { name: 'n' }],
    );
    const inputs = { a: values.a ?? '', b: values.b ?? '', n: '' };
    const r = go(w, inputs, { execute: async (s) => (s.id === 'n' ? { output: 'n', json: { count: 2 } } : { output: s.id }) });
    await r.run;
    assert.equal(r.done().includes('yes'), want, `${left} ${op} ${right ?? ''} with ${JSON.stringify(values)}`);
  }
});

test('independent steps run together, up to the limit', async () => {
  let live = 0;
  let peak = 0;
  const w = wf([agent('a'), agent('b'), agent('c'), agent('d')]);
  const r = go(
    w,
    {},
    {
      parallel: 2,
      execute: async () => {
        peak = Math.max(peak, ++live);
        await sleep(10);
        live--;
        return { output: 'ok' };
      },
    },
  );
  await r.run;
  assert.equal(peak, 2);
  assert.deepEqual(r.done().sort(), ['a', 'b', 'c', 'd']);
});

test('a loop repeats its nested graph, over a list or up to its limit', async () => {
  const body = {
    steps: [agent('one', 'item {{loop.item}} at {{loop.index}}'), step('two', 'shell', 'echo {{loop.item}}')],
    edges: [{ from: 'one', to: 'two' }],
  };
  const w = wf(
    [step('p', 'python', 'print(1)'), step('l', 'loop', undefined, { loop: { limit: 10, items: '{{steps.p.json}}', graph: body } })],
    [{ from: 'p', to: 'l' }],
  );
  const seen = [];
  const r = go(
    w,
    {},
    {
      execute: async (s, context) => {
        seen.push([s.id, s.text, context.loop ? context.loop.index : -1]);
        if (s.id === 'p') return { output: '["a","b","c"]', json: ['a', 'b', 'c'] };
        return { output: `${s.id} ok` };
      },
    },
  );
  await r.run;
  assert.deepEqual(
    seen.filter(([id]) => id === 'one').map(([, text]) => text),
    ['item a at 0', 'item b at 1', 'item c at 2'],
  );
  assert.deepEqual(keys(r.logs, 'done'), ['p', 'l/0/one', 'l/0/two', 'l/1/one', 'l/1/two', 'l/2/one', 'l/2/two', 'l']);
  assert.match(lastOf(r.logs, 'l').output, /3 iterations/);
  // Nested steps don't leak into the next turn, and the steps around them are visible.
  const outer = seen.find(([id, , index]) => id === 'one' && index === 1);
  assert.ok(outer);

  const plain = wf([
    step('l', 'loop', undefined, { loop: { limit: 3, graph: { steps: [agent('a', 'turn {{loop.index}}')], edges: [] } } }),
  ]);
  const turns = [];
  const r2 = go(
    plain,
    {},
    {
      execute: async (s, context) => {
        turns.push(context.loop.item);
        return { output: 'ok' };
      },
    },
  );
  await r2.run;
  assert.deepEqual(turns, [0, 1, 2]);

  // The limit cuts a long list down.
  const capped = wf([step('l', 'loop', undefined, { loop: { limit: 2, graph: { steps: [agent('a')], edges: [] } } })]);
  const r3 = go(capped, {}, { execute: async () => ({ output: 'x', json: [1, 2, 3, 4, 5] }) });
  await r3.run;
  assert.match(lastOf(r3.logs, 'l').output, /2 iterations/);
});

test('nested loop steps see the graph around it, and a nested failure fails the run', async () => {
  const inner = { steps: [agent('x', 'about {{steps.outside.output}} for {{loop.item}}')], edges: [] };
  const w = wf(
    [
      agent('outside'),
      step('l', 'loop', undefined, {
        loop: { limit: 2, graph: { steps: [step('n', 'loop', undefined, { loop: { limit: 2, graph: inner } })], edges: [] } },
      }),
    ],
    [{ from: 'outside', to: 'l' }],
  );
  const seen = [];
  const r = go(
    w,
    {},
    {
      execute: async (s) => {
        seen.push([s.key ?? s.id, s.text]);
        if (s.id === 'x') throw new Error('no');
        return { output: 'outside' };
      },
    },
  );
  await assert.rejects(r.run, /Step "X" failed: no/);
  assert.equal(seen.find(([id]) => id === 'x')[1], 'about outside for 0');
  assert.deepEqual(keys(r.logs, 'error'), ['l/0/n/0/x', 'l/0/n', 'l']);
  assert.deepEqual(keys(r.logs, 'done'), ['outside']);
});

test('a failing step cancels what runs beside it and stops the run', async () => {
  const w = wf(
    [agent('fast', 'fails'), agent('slow', 'waits'), agent('later', 'never starts'), agent('after', 'also never')],
    [
      { from: 'fast', to: 'after' },
      { from: 'after', to: 'later' },
      { from: 'slow', to: 'after' },
    ],
  );
  const seen = [];
  const r = go(
    w,
    {},
    {
      parallel: 3,
      execute: async (s, context, signal) => {
        seen.push(s.id);
        if (s.id === 'fast') {
          await sleep(5);
          throw new Error('the tests are red');
        }
        if (s.id === 'slow') return sleep(400, signal).then(() => ({ output: 'finished' }));
        return { output: 'x' };
      },
    },
  );
  await assert.rejects(r.run, (e) => /the tests are red/.test(e.message) && e.stepId === 'fast');
  assert.deepEqual(seen.sort(), ['fast', 'slow']);
  assert.deepEqual(keys(r.logs, 'error'), ['fast']);
  assert.deepEqual(keys(r.logs, 'stopped'), ['slow']);
  assert.deepEqual(r.done(), []);
});

test('a non-zero exit code fails the step and keeps its output', async () => {
  const w = wf([step('t', 'shell', 'npm test'), agent('after')], [{ from: 't', to: 'after' }]);
  const r = go(w, {}, { execute: async () => ({ output: 'FAIL 1 of 3', exitCode: 1 }) });
  await assert.rejects(r.run, /Step "T" failed with exit code 1:\s*FAIL 1 of 3/);
  assert.equal(lastOf(r.logs, 't').status, 'error');
  assert.equal(lastOf(r.logs, 't').output, 'FAIL 1 of 3');
  assert.equal(lastOf(r.logs, 't').exitCode, 1);
  assert.deepEqual(r.done(), []);
});

test('stopping the run cancels every step at once and throws Stopped', async () => {
  const c = new AbortController();
  const w = wf([agent('a'), agent('b'), agent('c', 'never')], [{ from: 'b', to: 'c' }]);
  const logs = [];
  const run = runGraph(
    w,
    {},
    {
      signal: c.signal,
      parallel: 2,
      log: (e) => logs.push(e),
      execute: (s, context, signal) =>
        s.id === 'b' ? sleep(400, signal).then(() => ({ output: 'late' })) : sleep(20, signal).then(() => ({ output: 'ok' })),
    },
  );
  setTimeout(() => c.abort(), 30);
  await assert.rejects(run, /Stopped/);
  assert.ok(isStopped(await run.catch((e) => e)));
  assert.deepEqual(
    logs.filter((l) => l.status === 'stopped').map((l) => l.stepId),
    ['b'],
  );
  assert.deepEqual(
    logs.filter((l) => l.status === 'done').map((l) => l.stepId),
    ['a'],
  );
});

test('a retry reuses the steps that already finished, by key, loops included', async () => {
  const loopBody = { steps: [agent('one'), agent('two')], edges: [{ from: 'one', to: 'two' }] };
  const w = wf(
    [agent('first'), step('l', 'loop', undefined, { loop: { limit: 2, graph: loopBody } }), agent('last', '{{steps.first.output}}')],
    [
      { from: 'first', to: 'l' },
      { from: 'l', to: 'last' },
    ],
  );
  const previous = [
    { key: 'first', stepId: 'first', title: 'First', status: 'done', startedAt: 0, endedAt: 1, output: 'what I learned' },
    { key: 'l/0/one', stepId: 'one', title: 'One', status: 'done', startedAt: 0, endedAt: 1, output: 'turn 0' },
    { key: 'l/0/two', stepId: 'two', title: 'Two', status: 'error', startedAt: 0, endedAt: 1 },
    { key: 'l/1/one', stepId: 'one', title: 'One', status: 'running', startedAt: 0 },
  ];
  const ran = [];
  const r = go(
    w,
    {},
    {
      previous,
      execute: async (s) => {
        ran.push(s.id);
        return { output: `new ${s.id}` };
      },
    },
  );
  await r.run;
  assert.deepEqual(ran, ['two', 'one', 'two', 'last']);
  assert.equal(lastOf(r.logs, 'first').output, 'what I learned'); // not run again, but still referred to
  assert.match(lastOf(r.logs, 'last').status, /done/);
  // A step that was skipped before is decided again: the branch may have changed.
  const w2 = wf(
    [{ id: 'c', title: 'c', kind: 'condition', condition: { left: '{{inputs.v}}', op: 'set' } }, agent('yes'), agent('no')],
    [
      { from: 'c', to: 'yes', when: 'true' },
      { from: 'c', to: 'no', when: 'false' },
    ],
    [{ name: 'v' }],
  );
  const ran2 = [];
  const r2 = go(
    w2,
    { v: 'yes now' },
    {
      previous: [
        { key: 'c', stepId: 'c', title: 'c', status: 'done', startedAt: 0, endedAt: 1, output: 'false' },
        { key: 'yes', stepId: 'yes', title: 'yes', status: 'skipped', startedAt: 0, endedAt: 1 },
      ],
      execute: async (s) => {
        ran2.push(s.id);
        return { output: s.id };
      },
    },
  );
  await r2.run;
  assert.deepEqual(ran2, ['no']);
  assert.deepEqual(keys(r2.logs, 'done'), ['c', 'no']);
});

test('a required input with no value stops the run before anything runs', async () => {
  const w = wf([agent('a')], [], [{ name: 'version', required: true }]);
  const ran = [];
  const r = go(
    w,
    { version: '  ' },
    {
      execute: async (s) => {
        ran.push(s.id);
        return { output: 'x' };
      },
    },
  );
  await assert.rejects(r.run, /Input "version" needs a value/);
  assert.deepEqual(ran, []);
  // defaults fill in, and the words after the command are always there as prompt
  const r2 = go(
    wf([agent('a', '{{inputs.version}} {{inputs.prompt}}')], [], [{ name: 'version', default: '1.0.0' }]),
    { prompt: 'and push it' },
    {
      execute: async (s) => {
        assert.equal(s.text, '1.0.0 and push it');
        return { output: 'x' };
      },
    },
  );
  await r2.run;
});

test('a step that gives nothing back fails, and one that throws names its step', async () => {
  const r = go(wf([agent('a')]), {}, { execute: async () => undefined });
  await assert.rejects(r.run, /Step "A" gave back no result/);
  const r2 = go(wf([agent('a')]), {}, { execute: async () => ({ output: 42 }) });
  await r2.run;
  assert.equal(lastOf(r2.logs, 'a').output, '42');
});

// ---- The data a script step gets ---------------------------------------------------------------

test('the workflow object is encoded so nothing in it can break out', () => {
  const tricky = {
    quote: "it's 'quoted'",
    back: 'a\\b',
    dollar: '$HOME $(whoami) `id`',
    nl: 'line1\nline2',
    hash: '#!/bin/sh',
    semi: 'a; rm -rf /',
    smart: '“quoted” ’x’',
    emoji: '🚀 done',
    braces: '{{inputs.a}}',
  };
  const context = {
    inputs: { version: '1.2.3', prompt: 'do it' },
    steps: { a: { output: JSON.stringify(tricky), json: tricky, exitCode: 0 } },
    loop: { item: tricky, index: 2 },
  };
  const object = data.workflowData(context);
  const json = data.dataJson(object);
  assert.deepEqual(JSON.parse(json).steps.a.json, tricky);
  assert.deepEqual(JSON.parse(json).loop, { item: tricky, index: 2 });
  assert.equal(JSON.parse(json).inputs.version, '1.2.3');

  // PowerShell: nothing but base64 goes into the line, so smart quotes can't open a string.
  const ps = data.powershellData(object);
  assert.match(
    ps,
    /^\$workflow = \[Text\.Encoding\]::UTF8\.GetString\(\[Convert\]::FromBase64String\("([A-Za-z0-9+/=]+)"\)\) \| ConvertFrom-Json$/,
  );
  assert.equal(Buffer.from(/"([A-Za-z0-9+/=]+)"/.exec(ps)[1], 'base64').toString('utf8'), json);

  // POSIX sh: one assignment, and a quote in the data can't end it.
  const sh = data.posixData(object);
  assert.match(sh, /^WORKFLOW_JSON='.*'\nexport WORKFLOW_JSON$/s);
  const encoded = /^WORKFLOW_JSON='(.*)'$/m.exec(sh)[1];
  assert.ok(!/'\n/.test(encoded));
  // Unwrapping it the way sh does brings the JSON back.
  assert.equal(encoded.replace(/'\\''/g, "'"), json);

  // Python: base64 again, and the same bytes come out.
  const py = data.pythonData(object);
  assert.match(
    py,
    /^import base64 as _wf_b64, json as _wf_json\nworkflow = _wf_json\.loads\(_wf_b64\.b64decode\("([A-Za-z0-9+/=]+)"\)\.decode\("utf-8"\)\)$/,
  );
  assert.equal(Buffer.from(/b64decode\("([A-Za-z0-9+/=]+)"\)/.exec(py)[1], 'base64').toString('utf8'), json);

  // JavaScript: an arbitrary key stays a property of the object, not a method or a prototype.
  const js = data.javascriptData(object);
  const made = new Function(`${js.replace('globalThis.workflow =', 'const workflow =')} return workflow;`)();
  assert.deepEqual(made, JSON.parse(json));
  assert.equal(Object.getPrototypeOf(made.steps.a.json), Object.prototype);
  const proto =
    new Function(data.javascriptData({ inputs: { '__proto__.polluted': 'x', '<weird>': 1 }, steps: {} })) &&
    new Function(
      `${data.javascriptData({ inputs: { ['__proto__']: { polluted: 'x' } }, steps: {} }).replace('globalThis.workflow =', 'const workflow =')} return workflow;`,
    )();
  assert.deepEqual(Object.keys(proto.inputs), ['__proto__']);
  assert.equal(proto.inputs.__proto__.polluted, 'x');

  assert.equal(data.base64Utf8('a'), 'YQ==');
  assert.equal(data.base64Utf8('“🚀”'), Buffer.from('“🚀”', 'utf8').toString('base64'));
  assert.equal(data.psQuote("it's"), "it''s");
  assert.equal(data.shQuote("it's"), "it'\\''s");
});

test("a step's JSON is read out of what the tools really print", () => {
  assert.deepEqual(data.extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(data.extractJson('Doing work.\n```json\n{"a":1}\n```\nDone.'), { a: 1 });
  assert.deepEqual(data.extractJson('```json\n{"first":1}\n```\ntext\n```json\n{"last":2}\n```\n'), { last: 2 });
  // shell: stdout then the tool's own report.
  assert.deepEqual(data.extractJson('prelude\n{\n  "ok": true,\n  "n": 2\n}\n\n[exit code: 0]'), { ok: true, n: 2 });
  assert.deepEqual(data.extractJson('text\n[stderr]\nnot json at all\n\n[timed out; the process was killed]'), undefined);
  // what a script returned rather than printed.
  assert.deepEqual(data.extractJson('[files written: out.json]\n\n=> {"ok":true}'), { ok: true });
  // stderr is the last place to look, not the first.
  assert.deepEqual(data.extractJson('{"from":"stdout"}\n[stderr]\n{"from":"stderr"}\n[exit code: 1]'), { from: 'stdout' });
  assert.equal(data.extractJson('no json here'), undefined);
  assert.deepEqual(data.extractJson('[1,2,3] trailing'), [1, 2, 3]);
});

// ---- The adapters a step runs through -----------------------------------------------------------

const tools = [];
let agentRuns = [];
let desktop = null;
const execute = load('workflows/execute.ts', {
  '@/lib/storage': { uid: () => `c${tools.length + agentRuns.length}` },
  '@/lib/tools': {
    executeTool: async (call, ctx) => {
      tools.push({ call, ctx });
      return toolsReturn;
    },
  },
  '@/lib/subagents': {
    runWorkflowAgent: async (o) => {
      agentRuns.push(o);
      return agentReturn;
    },
  },
  '@/platform/desktop': { desktopConfig: () => desktop },
  './data': data,
});
let toolsReturn = { output: 'ok' };
let agentReturn = { status: 'done', output: 'report', files: [] };
const context = { inputs: { version: '1.2.3' }, steps: { a: { output: 'from a' } } };
const signal = new AbortController().signal;

test('an agent step runs a subagent and reads its report', async () => {
  agentRuns = [];
  agentReturn = { status: 'done', output: 'Bumped to 1.2.3.\n```json\n{"version":"1.2.3"}\n```', files: ['app.json'] };
  const result = await execute.executeStep('chat1', 'run1', agent('bump', 'Bump to 1.2.3'), context, signal);
  assert.equal(agentRuns.length, 1);
  assert.equal(agentRuns[0].conversationId, 'chat1');
  assert.equal(agentRuns[0].runId, 'run1');
  assert.equal(agentRuns[0].stepId, 'bump');
  assert.match(agentRuns[0].prompt, /^Bump to 1\.2\.3\n\n/);
  assert.match(agentRuns[0].prompt, /start your report with "FAILED:"/);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.json, { version: '1.2.3' });

  agentReturn = { status: 'done', output: 'FAILED: no version file in the repo', files: [] };
  const failed = await execute.executeStep('chat1', 'run1', agent('bump', 'Bump'), context, signal);
  assert.equal(failed.exitCode, 1);
  assert.match(failed.output, /FAILED: no version file/);

  agentReturn = { status: 'error', output: 'The subagent failed: HTTP 429', files: [] };
  assert.equal((await execute.executeStep('chat1', 'run1', agent('bump', 'Bump'), context, signal)).exitCode, 1);

  agentReturn = { status: 'stopped', output: 'The user stopped this subagent before it finished.', files: [] };
  await assert.rejects(execute.executeStep('chat1', 'run1', agent('bump', 'Bump'), context, signal), /stopped this subagent/);

  agentReturn = { status: 'done', output: 'x', files: [] };
  await execute.executeStep('chat1', 'run1', { id: 'b', title: 'B', kind: 'agent', text: 'do', model: 'ep/model' }, context, signal);
  assert.equal(agentRuns.at(-1).model, 'ep/model');
});

test('a script step goes through the chat’s own run tools with the data in front', async () => {
  tools.length = 0;
  toolsReturn = { output: 'hi\n\n[exit code: 0]', files: ['out.txt'] };
  desktop = { os: 'windows', shell: 'PowerShell' };
  const ps = await execute.executeStep('chat1', 'run1', step('s', 'shell', 'Write-Host hi'), context, signal);
  assert.equal(tools.at(-1).call.name, 'run_shell');
  assert.match(tools.at(-1).call.input.command, /^\$workflow = \[Text\.Encoding\]::UTF8\.GetString/);
  assert.match(tools.at(-1).call.input.command, /\r\nWrite-Host hi$/);
  assert.equal(tools.at(-1).ctx.conversationId, 'chat1');
  assert.equal(tools.at(-1).ctx.messageId, 'run1');
  assert.equal(ps.exitCode, 0);
  // The next step gets what the command printed, not the tool's footer.
  assert.equal(ps.output, 'hi');
  // A footer the step printed itself stays in its output and doesn't decide anything.
  toolsReturn = { output: 'one\n\n[exit code: 0]\n\ntwo\n\n[exit code: 0]' };
  const echoed = await execute.executeStep('chat1', 'run1', step('s', 'shell', 'echo'), context, signal);
  assert.deepEqual([echoed.output, echoed.exitCode], ['one\n\n[exit code: 0]\n\ntwo', 0]);

  toolsReturn = { output: 'boom\n\n[stderr]\nno such file\n\n[exit code: 3]', isError: true };
  const boom = await execute.executeStep('chat1', 'run1', step('s', 'shell', 'false'), context, signal);
  assert.equal(boom.exitCode, 3);
  assert.match(boom.output, /boom\n\n\[stderr\]\nno such file/);
  toolsReturn = { output: '[timed out; the process was killed]', isError: true };
  assert.equal((await execute.executeStep('chat1', 'run1', step('s', 'shell', 'sleep 999'), context, signal)).exitCode, 1);

  desktop = null; // the phone's shell
  toolsReturn = { output: 'hi' };
  await execute.executeStep('chat1', 'run1', step('s', 'shell', 'echo hi'), context, signal);
  assert.match(tools.at(-1).call.input.command, /^WORKFLOW_JSON='/);
  assert.match(tools.at(-1).call.input.command, /\necho hi$/);

  await execute.executeStep('chat1', 'run1', step('p', 'python', 'print(workflow["inputs"]["version"])'), context, signal);
  assert.equal(tools.at(-1).call.name, 'run_python');
  assert.match(tools.at(-1).call.input.code, /^import base64 as _wf_b64/);
  assert.match(tools.at(-1).call.input.code, /\nprint\(workflow\["inputs"\]\["version"\]\)$/);
  assert.equal(tools.at(-1).call.input.timeout_seconds, execute.STEP_TIMEOUT_S);

  await execute.executeStep('chat1', 'run1', step('j', 'javascript', 'return workflow.steps.a.output'), context, signal);
  assert.equal(tools.at(-1).call.name, 'run_javascript');
  assert.match(tools.at(-1).call.input.code, /^globalThis\.workflow = JSON\.parse\("/);
  assert.deepEqual(tools.at(-1).call.input.input_files, undefined);

  // Only a shell's last block decides an exit code: a script that prints that footer keeps it as text.
  toolsReturn = { output: 'print [exit code: 0]\nmore\n\n=> {"ok":true}\n\n[files written: out.json]' };
  const py = await execute.executeStep('chat1', 'run1', step('p', 'python', 'print(1)'), context, signal);
  assert.deepEqual([py.output, py.exitCode, py.json], ['print [exit code: 0]\nmore', 0, { ok: true }]);

  // The runner's own kinds never reach the tools.
  tools.length = 0;
  assert.deepEqual(
    await execute.executeStep(
      'chat1',
      'run1',
      { id: 'c', title: 'c', kind: 'condition', condition: { left: 'x', op: 'set' } },
      context,
      signal,
    ),
    { output: '', exitCode: 0 },
  );
  assert.deepEqual(await execute.executeStep('chat1', 'run1', { id: 'j', title: 'j', kind: 'join' }, context, signal), {
    output: '',
    exitCode: 0,
  });
  assert.deepEqual(
    await execute.executeStep(
      'chat1',
      'run1',
      { id: 'l', title: 'l', kind: 'loop', loop: { limit: 1, graph: { steps: [], edges: [] } } },
      context,
      signal,
    ),
    { output: '', exitCode: 0 },
  );
  assert.equal(tools.length, 0);

  // A tool that is switched off fails the step instead of pretending to have run.
  toolsReturn = { output: 'Unknown tool "run_shell".', isError: true };
  assert.equal((await execute.executeStep('chat1', 'run1', step('s', 'shell', 'echo hi'), context, signal)).exitCode, 1);
  assert.equal(execute.isPowerShell(), false);
});
