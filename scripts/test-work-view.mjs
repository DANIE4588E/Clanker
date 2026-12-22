import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function load(file, bindings = {}, source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')) {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', outputText)(
    (name) => {
      if (name in bindings) return bindings[name];
      throw new Error(`Unexpected import ${name} in ${file}`);
    }, module, module.exports,
  );
  return module.exports;
}

// The work view of an orchestrated reply: which role is working, on which model, and why the work
// changed hands — while it streams, folded to one step, and afterwards as history. That is the
// phases read back off a reply (lib/orchestrationView), what a handoff says (tools/describe), and
// the phase line and handoff row (MessageBubble, ToolCall).

const notes = load('src/lib/notes.ts');
const sources = { sourcesOf: () => [], sitesOf: () => ({ sites: [], searched: false }) };
const streamParts = load('src/lib/streamParts.ts', { './notes': notes, './sources': sources });
const orchestration = load('src/lib/orchestration.ts');
const view = load('src/lib/orchestrationView.ts', { './orchestration': orchestration, './streamParts': streamParts });
const describe = load('src/lib/tools/describe.ts', {
  '../orchestration': orchestration,
  './deferred': { TOOL_CALL: 'tool_call', TOOL_DESCRIBE: 'tool_describe', TOOL_SEARCH: 'tool_search', callTarget: (p) => p, namesOf: () => [], queriesOf: () => [] },
  './plan': { todosOf: () => [] },
  './plugins': { PLUGIN_LABELS: {} },
  '../plugins/catalog': { pluginOfTool: () => undefined, pluginTools: () => [] },
});
const HANDOFF = orchestration.HANDOFF;

const handoff = (id, summary, status = 'done') => ({ type: 'tool', id, name: HANDOFF, input: { summary }, status, startedAt: 1000, durationMs: 300 });
const tool = (id, name = 'read_file', input = { path: 'a.ts' }) => ({ type: 'tool', id, name, input, status: 'done', startedAt: 1000, durationMs: 300 });
const text = (value) => ({ type: 'text', text: value });
const step = (role, model, reason, tokens = 10) => ({ tokens, ms: 1000, input: 100, cached: 50, role, model, reason });

// ---------------------------------------------------------------- the phases of a reply

test('a reply no orchestrator ran has no phases, so the work view says nothing extra', () => {
  assert.deepEqual(view.phasesOf({ content: [tool('a'), text('Done')], model: 'gpt-5.2' }), []);
  assert.equal(view.lastPhase([]), undefined);
});

test('the role at work names itself, its model and why it is working', () => {
  const phases = view.phasesOf({
    content: [tool('a')],
    model: 'strong',
    orchestration: { role: 'planner', model: 'strong', reason: 'Planning', name: 'Demo Duo' },
  });
  assert.deepEqual(phases, [{ role: 'planner', name: 'Planner', model: 'strong', reason: 'Planning' }]);
  assert.equal(view.phaseText(view.lastPhase(phases)), 'Planner · strong · Planning');
  assert.equal(view.phaseText(view.lastPhase(phases), false), 'Planner · strong');
});

test('an orchestrator pair is not a role: its name never shows as who worked', () => {
  const phases = view.phasesOf({
    content: [tool('a'), handoff('h1', 'Do it'), text('Done')],
    model: 'strong',
    steps: [step('planner', 'strong', 'Planning'), step('executor', 'cheap', 'Executing plan')],
    orchestration: { role: 'executor', model: 'cheap', reason: 'Executing plan', name: 'Demo Duo' },
  });
  assert.deepEqual(phases.map((p) => p.name), ['Planner', 'Executor'], '"Demo Duo" is the pair, not a role');
  assert.equal(view.phaseChain(phases), 'Planner · strong → Executor · cheap');
});

test('handoffs split the reply into the roles that did each stretch', () => {
  const parts = [tool('plan'), handoff('h1', 'Read the config, then edit it.'), tool('edit'), handoff('h2', 'Edited and tested.'), tool('check')];
  const phases = view.phasesOf({
    content: parts,
    steps: [step('planner', 'strong', 'Planning'), step('executor', 'cheap', 'Executing plan'), step('planner', 'strong', 'Reviewing report')],
    model: 'strong',
    orchestration: { role: 'planner', model: 'strong', reason: 'Reviewing report', name: 'Demo Duo' },
  });
  assert.deepEqual(
    phases.map((p) => [p.role, p.model, p.reason]),
    [['planner', 'strong', 'Planning'], ['executor', 'cheap', 'Executing plan'], ['planner', 'strong', 'Reviewing report']]
  );
  assert.equal(view.phaseText(view.lastPhase(phases)), 'Planner · strong · Reviewing report');
  // A model a later stretch comes back to is said again, so the chain reads in order.
  assert.equal(view.phaseChain(phases), 'Planner · strong → Executor · cheap → Planner · strong');
  assert.equal(view.phaseAfter(phases, parts[3])?.name, 'Planner', 'the second handoff starts the review phase');
  assert.equal(view.phaseAfter(phases, parts[1])?.name, 'Executor');
  assert.equal(view.phaseAfter(phases, parts[0]), undefined, 'a plain call started no phase');
});

test('roles alternate back from the one the reply is on when the steps say nothing', () => {
  const parts = [tool('a'), handoff('h1', 'Do it'), tool('b'), handoff('h2', 'Reported'), tool('c')];
  const phases = view.phasesOf({ content: parts, model: 'strong', orchestration: { role: 'planner', model: 'strong', reason: 'Reviewing report', name: 'Demo Duo' } });
  assert.deepEqual(phases.map((p) => p.role), ['planner', 'executor', 'planner']);
  assert.equal(phases[2].reason, 'Reviewing report', 'the phase the reply is on keeps its reason');
  assert.equal(phases[1].reason, undefined, 'what an older phase ran on is not invented');
  assert.equal(phases[0].model, 'strong');
});

test('a review that changed the role without a call is still its own stretch', () => {
  const phases = view.phasesOf({
    content: [tool('a'), handoff('h1', 'Do it'), tool('b')],
    steps: [step('planner', 'strong', 'Planning'), step('executor', 'cheap', 'Executing plan'), step('planner', 'strong', 'Repeated verification failure')],
    model: 'strong',
    orchestration: { role: 'planner', model: 'strong', reason: 'Repeated verification failure', name: 'Demo Duo' },
  });
  assert.deepEqual(
    phases.map((p) => [p.role, p.reason]),
    [['planner', 'Planning'], ['executor', 'Executing plan'], ['planner', 'Repeated verification failure']]
  );
});

test('a refused or unfinished handoff did not move the work', () => {
  const refused = handoff('h1', 'half a plan', 'error');
  const running = handoff('h2', 'still being written', 'running');
  const phases = view.phasesOf({ content: [tool('a'), refused, running], model: 'strong', orchestration: { role: 'planner', model: 'strong', reason: 'Planning', name: 'Demo Duo' } });
  assert.equal(phases.length, 1, 'neither call started a phase');
  assert.equal(view.handoffText(view.phaseAfter(phases, refused), refused), 'Handoff refused');
  assert.equal(view.handoffText(view.phaseAfter(phases, running), running), 'Handing over the work');
  assert.equal(view.handoffText(phases[0], handoff('h3', 'done now')), 'Handed to Planner · strong · Planning', 'the phase model goes with it');
});

test('the handoffs of a streaming reply are read as its parts fold', () => {
  const start = [tool('a'), handoff('h1', 'Do it')];
  assert.equal(view.streamedHandoffs(start).length, 1);
  // The same reply, one token and one call further on: the fold picks up where it was.
  const grown = [...start, text('Working'), { ...handoff('h2', 'Reported'), status: 'writing' }];
  assert.deepEqual(view.streamedHandoffs(grown).map((p) => p.id), ['h1', 'h2']);
  assert.deepEqual(view.streamedHandoffs(grown.slice(0, 2)).map((p) => p.id), ['h1'], 'an older prefix still reads the same');
});

test('models are named the way the caller shows them', () => {
  const phases = view.phasesOf({ content: [], model: 'gpt-5.2', orchestration: { role: 'planner', model: 'gpt-5.2', reason: 'Planning', name: 'Demo Duo' } }, (m) => m.toUpperCase());
  assert.equal(phases[0].model, 'GPT-5.2');
});

// ---------------------------------------------------------------- what a handoff says

test('the step label names the handover and what was handed over', () => {
  assert.equal(describe.describeCall(HANDOFF, { summary: 'Read the config, change the port, run the tests.' }), 'Hand off: Read the config, change the port, run the tests.');
  assert.equal(describe.describeCall(HANDOFF, {}), 'Hand off the work');
  assert.equal(describe.describeCall(HANDOFF, { summary: 'x'.repeat(120) }), `Hand off: ${'x'.repeat(60)}…`, 'kept to one concise line');
  assert.equal(
    describe.summarizeCalls([{ name: HANDOFF, input: { summary: 'Do it' }, status: 'done' }, { name: 'read_file', input: { path: 'a' }, status: 'done' }, { name: HANDOFF, input: { summary: 'Back' }, status: 'done' }]),
    'Handed the work over, read a file',
    'a step that did several things says the handover once'
  );
});

test('the handoff row names the role, the model and the reason', () => {
  const parts = [tool('a'), handoff('h1', 'Do it'), tool('b')];
  const phases = view.phasesOf({
    content: parts,
    steps: [step('planner', 'strong', 'Planning'), step('executor', 'cheap', 'Executing plan')],
    model: 'strong',
    orchestration: { role: 'executor', model: 'cheap', reason: 'Executing plan', name: 'Demo Duo' },
  });
  assert.equal(view.handoffText(phases[1], parts[1]), 'Handed to Executor · cheap · Executing plan');
  assert.equal(view.handoffSummary(handoff('h1', '  The plan, in short.  ')), 'The plan, in short.');
  assert.equal(view.handoffSummary({ type: 'tool', id: 'x', name: HANDOFF, input: {}, status: 'done' }), '');
});

// ---------------------------------------------------------------- the work view itself

const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
const Fragment = Symbol('Fragment');
const component = (name) => Object.assign((props) => jsx(name, props), { displayName: name });
const colors = {};
const useTheme = () => ({ colors });
let detail;

const policy = load('src/lib/replyDetail.ts');
const hook = load('src/lib/useDisclosure.ts', { './replyDetail': policy, react: { useState: (initial) => [initial, () => {}] } });
const native = Object.fromEntries(['ActivityIndicator', 'Pressable', 'Text', 'View'].map((n) => [n, component(n)]));
native.Platform = { OS: 'web' };
native.StyleSheet = { create: (s) => s, hairlineWidth: 1 };

const named = {
  '@/lib/messageFooter': load('src/lib/messageFooter.ts'),
  '@/lib/chatIndex': { approvalsIn: () => [], pendingApprovals: () => [] },
  'expo-clipboard': {}, '@/lib/haptics': {},
  '@/lib/replyDetail': policy, '@/lib/useDisclosure': hook, '@/lib/notes': notes, '@/lib/sources': sources,
  '@/store/chats': { useChats: (select) => select({ conversations: {} }), messageText: ({ content }) => content.filter((p) => p.type === 'text').map((p) => p.text).join('') },
  '@/store/settings': { useSettings: (select) => select({ chatDetail: detail, decodeSpeed: false, cacheHits: false, friendlyModelNames: false }) },
  '@/store/localModels': { LOCAL_ENDPOINT_ID: 'local' },
  '@/lib/theme': { useTheme },
  '@/lib/useWorkspace': { useWorkspace: () => null },
  '@/lib/local/useActivityLabel': { useActivityLabel: () => '' },
  '@/lib/stats': { formatStats: () => '' },
  '@/lib/streamParts': streamParts,
  '@/lib/tools/questions': load('src/lib/tools/questions.ts'),
  '@/lib/orchestrationView': view,
  '@/lib/tools/describe': { ...describe, toolIcon: () => 'file' },
  '@/lib/messageList': { liveMessage: (row) => row },
  './FindHighlight': { useFindMarker: () => null },
  './SelectionArea': { useTextSelection: () => false, useSelectable: () => false, SelectionArea: component('SelectionArea'), areasSelect: false },
  './ToolCall': { toolIcon: () => 'file', ToolCall: component('ToolCall') },
  './Markdown': { Markdown: component('Markdown') },
  './TurnFiles': { filesOf: () => [], TurnFiles: component('TurnFiles') },
  './Sources': { SiteChips: component('SiteChips'), SourcesButton: component('SourcesButton') },
  './PlanCard': { PlanCard: component('PlanCard') },
  './ThinkingIndicator': { ThinkingIndicator: component('ThinkingIndicator') },
};
// Map imports these fixtures don't use to inert named components; the real ones above stay.
function stubsFor(file) {
  const out = {};
  const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  for (const match of source.matchAll(/import\s+(?:type\s+)?(?:\{([^}]+)\}|([\w]+))\s+from\s+'([^']+)'/g)) {
    const [, names, defaultName, path] = match;
    if (out[path]) continue;
    out[path] = defaultName ? { default: component(defaultName) } : Object.fromEntries(
      names.split(',').map((n) => n.trim().replace(/^type /, '')).map((n) => [n, component(n)]),
    );
  }
  return out;
}
const withStubs = (file, real) => Object.assign(stubsFor(file), real);
named['react/jsx-runtime'] = { jsx, jsxs: jsx, Fragment };
named.react = {
  Fragment, memo: (f) => f, useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useMemo: (f) => f(), useEffect: () => {},
};
named['react-native'] = native;
named['zustand/react/shallow'] = { useShallow: (s) => s };
const { MessageBubble } = load('src/components/MessageBubble.tsx', withStubs('src/components/MessageBubble.tsx', named));

function flatten(node, out = []) {
  if (node == null || typeof node === 'boolean') return out;
  if (Array.isArray(node)) { node.forEach((n) => flatten(n, out)); return out; }
  if (typeof node !== 'object') { out.push(node); return out; }
  if (typeof node.type === 'function') return flatten(node.type(node.props), out);
  out.push(node);
  flatten(node.props.children, out);
  return out;
}

const reply = (content, extra = {}) => ({ id: 'reply', role: 'assistant', content, createdAt: 1, status: 'done', model: 'strong', ...extra });
function render(message, mode = 'compact') {
  detail = mode;
  return flatten(jsx(MessageBubble, { conversationId: 'chat', side: true, message, isLast: true, onAnswerNow: () => {} }));
}
const labels = (nodes) => nodes.filter((n) => n?.props?.accessibilityLabel).map((n) => String(n.props.accessibilityLabel));
const texts = (nodes) => nodes.filter((n) => n?.type === 'Text').map((n) => String(n.props.children));

test('the folded work view names the role at work, its model and the reason', () => {
  const nodes = render(reply(
    [tool('a'), tool('b', 'read_file', { path: 'src/app.ts' }), text('Editing now')],
    { status: 'streaming', orchestration: { role: 'planner', model: 'strong', reason: 'Planning', name: 'Demo Duo' }, steps: [step('planner', 'strong', 'Planning')] }
  ));
  assert.ok(labels(nodes).includes('Planner · strong · Planning, show steps'), labels(nodes).join('\n'));
  assert.ok(texts(nodes).includes('Planner · strong · Planning'), 'the line itself carries it, not only its label');
  // The work's header, the line of who is at it, and the current step, all in the folded view.
  assert.ok(labels(nodes).filter((l) => l.endsWith(', show steps')).length >= 3, labels(nodes).join('\n'));
});

test('the folded work view follows the work to the executor', () => {
  const nodes = render(reply([tool('a'), handoff('h1', 'Read the config, change the port.'), tool('b', 'run_shell', { command: 'npm test' })], {
    status: 'streaming',
    orchestration: { role: 'executor', model: 'cheap', reason: 'Executing plan', name: 'Demo Duo' },
    steps: [step('planner', 'strong', 'Planning'), step('executor', 'cheap', 'Executing plan')],
  }));
  assert.ok(labels(nodes).includes('Executor · cheap · Executing plan, show steps'), labels(nodes).join('\n'));
  assert.ok(!labels(nodes).some((l) => l.startsWith('Planner ·')), 'one line, for the role working now');
});

test('a finished reply keeps the run as history, and a plain reply adds nothing', () => {
  const done = render(reply([tool('a'), handoff('h1', 'Do it'), tool('b', 'run_shell', { command: 'npm test' }), handoff('h2', 'Reported'), tool('c')], {
    orchestration: { role: 'planner', model: 'strong', reason: 'Reviewing report', name: 'Demo Duo' },
    steps: [step('planner', 'strong', 'Planning'), step('executor', 'cheap', 'Executing plan'), step('planner', 'strong', 'Reviewing report')],
  }));
  assert.ok(texts(done).includes('Planner · strong → Executor · cheap → Planner · strong'), texts(done).join('\n'));
  assert.ok(!texts(done).some((t) => t.includes('Reviewing report')), 'the reason belongs to the work in progress');
  const plain = render(reply([tool('a'), text('Done')], { steps: [{ tokens: 10, ms: 1000 }] }));
  assert.ok(!texts(plain).some((t) => /Planner|Executor/.test(t)), texts(plain).join('\n'));
});

test('a run that never changed hands says nothing once it is over', () => {
  const done = render(reply([tool('a'), text('Done')], { orchestration: { role: 'planner', model: 'strong', reason: 'Planning', name: 'Demo Duo' }, steps: [step('planner', 'strong', 'Planning')] }));
  assert.ok(!texts(done).some((t) => /Planner/.test(t)), texts(done).join('\n'));
});

test('an answered question shows as the user\'s bubble, in order, even with the work folded', () => {
  const input = { questions: [{ question: 'Which topic?', options: [{ label: 'Pandas' }] }] };
  const ask = (output, status = 'done') => ({ ...tool('q', 'ask_user', input), status, output });
  const shown = (part, mode, status) => render(reply([tool('a'), part, tool('b'), text('Here it is')], { status }), mode)
    .filter((n) => ['AnswerBubble', 'ToolCall', 'Markdown', 'QuestionCard'].includes(n?.type));
  const answered = ask('The user answered:\n\nWhich topic?\nAnswer: Pandas');
  const folded = shown(answered, 'compact');
  assert.deepEqual(folded.map((n) => n.type), ['AnswerBubble', 'Markdown']);
  assert.deepEqual(folded[0].props.given, { answers: ['Pandas'] });
  assert.deepEqual(shown(answered, 'verbose', 'streaming').map((n) => n.type), ['ToolCall', 'AnswerBubble', 'ToolCall', 'Markdown']);
  const typed = shown(ask('The user replied in their own words:\n\nSurprise me'), 'compact');
  assert.deepEqual(typed[0].props.given, { words: 'Surprise me' });
  assert.deepEqual(shown(ask('The user skipped the question without answering.'), 'compact').map((n) => n.type), ['Markdown']);
  assert.ok(shown(ask(undefined, 'running'), 'compact', 'streaming').some((n) => n.type === 'QuestionCard'));
});

test('the handoff call gets the phase it started and no other call does', () => {
  const nodes = render(reply([tool('a'), handoff('h1', 'Do it'), tool('b', 'run_shell', { command: 'npm test' })], {
    status: 'streaming',
    orchestration: { role: 'executor', model: 'cheap', reason: 'Executing plan', name: 'Demo Duo' },
    steps: [step('planner', 'strong', 'Planning'), step('executor', 'cheap', 'Executing plan')],
  }), 'verbose');
  const rows = nodes.filter((n) => n?.type === 'ToolCall').map((n) => ({ name: n.props.part.name, phase: n.props.phase?.name }));
  assert.deepEqual(rows, [
    { name: 'read_file', phase: undefined },
    { name: HANDOFF, phase: 'Executor' },
    { name: 'run_shell', phase: undefined },
  ]);
});

test('the handoff row reads as the handover and opens to what was handed over', () => {
  const toolCall = load('src/components/ToolCall.tsx', withStubs('src/components/ToolCall.tsx', {
    react: named.react,
    'react/jsx-runtime': named['react/jsx-runtime'],
    'react-native': native,
    '@/lib/orchestrationView': view,
    '@/lib/tools': { ...describe, lineChanges: () => '', toolIcon: () => 'file' },
    '@/lib/tools/describe': describe,
    '@/lib/tools/plan': { todosOf: () => [] },
    '@/lib/tools/ask': { questionsOf: () => [] },
    '@/lib/planning': { todoText: () => '' },
    '@/lib/useWorkspace': { useWorkspace: () => null },
    '@/lib/theme': { fonts: {}, useTheme },
    './SelectionArea': named['./SelectionArea'],
    './CodeBlock': { CodeBlock: component('CodeBlock') },
  }));
  const parts = [tool('a'), handoff('h1', 'Read the config, change the port, run the tests.')];
  const phases = view.phasesOf({
    content: parts,
    steps: [step('planner', 'strong', 'Planning'), step('executor', 'cheap', 'Executing plan')],
    model: 'strong',
    orchestration: { role: 'executor', model: 'cheap', reason: 'Executing plan', name: 'Demo Duo' },
  });
  const row = flatten(toolCall.ToolCall({ part: parts[1], phase: view.phaseAfter(phases, parts[1]) }));
  const folded = flatten(toolCall.ToolCall({ part: parts[1] }));
  assert.ok(texts(row).includes('Handed to Executor · cheap · Executing plan'), texts(row).join('\n'));
  assert.ok(labels(row).includes('Handed to Executor · cheap · Executing plan, show what was handed over'), labels(row).join('\n'));
  // What was handed over is a tap away, not in the way of the reply's numbers.
  assert.ok(!texts(folded).some((t) => t.includes('change the port')), texts(folded).join('\n'));
});
