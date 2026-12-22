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
const policy = load('src/lib/replyDetail.ts');
const modes = ['compact', 'normal', 'detailed', 'verbose'];

test('running detail matrix and the newest summary advancing', () => {
  const expected = [
    [false, false, false], [true, false, false], [true, false, true], [true, true, true],
  ];
  modes.forEach((mode, i) => {
    const state = policy.replyDetail(mode, true);
    assert.deepEqual([state.workOpen, state.summaryOpen(false), state.summaryOpen(true)], expected[i], mode);
  });
  const detailed = policy.replyDetail('detailed', true);
  assert.equal(detailed.summaryOpen(true), true, 'newest group starts expanded');
  assert.equal(detailed.summaryOpen(false), false, 'same group folds once another arrives');
});

test('completion always folds summaries and only verbose keeps work open', () => {
  for (const mode of modes) {
    const state = policy.replyDetail(mode, false);
    assert.equal(state.workOpen, mode === 'verbose', mode);
    assert.equal(state.summaryOpen(false), false);
    assert.equal(state.summaryOpen(true), false);
  }
});

// Small hook runner: exercises the real disclosure hook through phase transitions, without native modules.
function disclosureRunner() {
  let state, dirty;
  const { useDisclosure } = load('src/lib/useDisclosure.ts', {
    './replyDetail': policy,
    react: { useState(initial) { state ??= initial; return [state, (next) => { state = next; dirty = true; }]; } },
  });
  return (fallback, scope) => {
    let result;
    do { dirty = false; result = useDisclosure(fallback, scope); } while (dirty);
    return result;
  };
}

test('manual choices survive tokens, reset on completion, and can be reopened afterwards', () => {
  for (const mode of modes) {
    const run = disclosureRunner();
    const live = `${mode}:streaming`;
    const done = `${mode}:done`;
    let [open, set] = run(mode !== 'compact', live);
    assert.equal(open, mode !== 'compact');
    set(true);
    assert.equal(run(false, live)[0], true, 'a tap survives streaming defaults');
    [open, set] = run(mode === 'verbose', done);
    assert.equal(open, mode === 'verbose', 'completion resets running taps');
    set(true);
    assert.equal(run(false, done)[0], true, 'finished work can be reopened');
    assert.equal(run(false, live)[0], false, 'resuming never revives a stale running tap');
  }
});

test('manual summary choices reset at completion and detail/steer changes reset taps', () => {
  const run = disclosureRunner();
  let [, set] = run(false, 'detailed:live');
  set(true);
  assert.equal(run(false, 'detailed:live')[0], true);
  assert.equal(run(false, 'detailed:done')[0], false);
  [, set] = run(false, 'detailed:done');
  set(true);
  assert.equal(run(false, 'normal:done')[0], false);
  [, set] = run(true, 'normal:live');
  set(true);
  assert.equal(run(false, 'normal:live:steered')[0], false);
});

// Render the real bubble with lightweight native/store stubs. All disclosure defaults, block
// grouping, notes and final answer visibility still come from production MessageBubble.tsx.
const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
const Fragment = Symbol('Fragment');
const component = (name) => Object.assign((props) => jsx(name, props), { displayName: name });
const colors = {};
let detail, selectedMessage;
const hook = load('src/lib/useDisclosure.ts', {
  './replyDetail': policy,
  react: { useState: (initial) => [initial, () => {}] },
});
const notes = load('src/lib/notes.ts');
const native = Object.fromEntries(['ActivityIndicator', 'Pressable', 'Text', 'View'].map((n) => [n, component(n)]));
native.Platform = { OS: 'web' };
native.StyleSheet = { create: (s) => s, hairlineWidth: 1 };
const named = {
  '@/lib/messageFooter': load('src/lib/messageFooter.ts'),
  '@/lib/chatIndex': { approvalsIn: () => [], pendingApprovals: () => [] },
  '@/lib/quotes': load('src/lib/quotes.ts'),
  '@/lib/mentions': { mentionSpans: (text) => [{ text }], sentLabels: () => [] },
  'expo-clipboard': {}, '@/lib/haptics': {},
  '@/lib/replyDetail': policy, '@/lib/useDisclosure': hook, '@/lib/notes': notes,
  '@/store/chats': { useChats: (select) => select({ conversations: {} }), messageText: () => 'Final answer' },
  '@/store/settings': { useSettings: (select) => select({ chatDetail: detail }) },
  '@/store/localModels': { LOCAL_ENDPOINT_ID: 'local' },
  '@/lib/theme': { useTheme: () => ({ colors }) },
  '@/lib/useWorkspace': { useWorkspace: () => null },
  '@/lib/local/useActivityLabel': { useActivityLabel: () => '' },
  '@/lib/sources': { sourcesOf: () => [], sitesOf: () => ({ sites: [], searched: false }) },
  '@/lib/stats': { formatStats: () => '' },
  '@/lib/tools/describe': { summarizeCalls: (tools) => tools.length ? 'Read files' : '', describeCall: () => 'Read file' },
  './FindHighlight': { useFindMarker: () => null },
  './SelectionArea': { useTextSelection: () => false, useSelectable: () => false, SelectionArea: component('SelectionArea') },
  './ToolCall': { toolIcon: () => 'file', ToolCall: component('ToolCall') },
  './Markdown': { Markdown: component('Markdown') },
  './TurnFiles': { filesOf: () => [], TurnFiles: component('TurnFiles') },
  './Sources': { SiteChips: component('SiteChips') },
};
named['@/lib/streamParts'] = load('src/lib/streamParts.ts', { './notes': notes, './sources': named['@/lib/sources'] });
const bubbleSource = readFileSync(new URL('../src/components/MessageBubble.tsx', import.meta.url), 'utf8');
// Map imports not used in these fixtures to inert named components/functions.
for (const match of bubbleSource.matchAll(/import\s+(?:type\s+)?(?:\{([^}]+)\}|([\w]+))\s+from\s+'([^']+)'/g)) {
  const [, names, defaultName, path] = match;
  if (named[path]) continue;
  named[path] = defaultName ? { default: component(defaultName) } : Object.fromEntries(
    names.split(',').map((n) => n.trim().replace(/^type /, '')).map((n) => [n, component(n)]),
  );
}
named['react/jsx-runtime'] = { jsx, jsxs: jsx, Fragment };
named.react = {
  Fragment, memo: (f) => f, useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useMemo: (f) => f(), useEffect: () => {},
};
named['react-native'] = native;
named['zustand/react/shallow'] = { useShallow: (s) => s };
const { MessageBubble } = load('src/components/MessageBubble.tsx', named);
function flatten(node, out = []) {
  if (node == null || typeof node === 'boolean') return out;
  if (Array.isArray(node)) { node.forEach((n) => flatten(n, out)); return out; }
  if (typeof node !== 'object') { out.push(node); return out; }
  if (typeof node.type === 'function') return flatten(node.type(node.props), out);
  out.push(node);
  flatten(node.props.children, out);
  return out;
}
const tool = (id) => ({ type: 'tool', id, name: 'read_file', input: {}, status: 'done' });
const text = (value) => ({ type: 'text', text: value });
function render(mode, status = 'streaming', content = [
  tool('a'), text('<note>Progress one</note>'), tool('b'), tool('c'), text('Final answer'),
]) {
  detail = mode;
  selectedMessage = { id: 'reply', role: 'assistant', createdAt: 1, status, content };
  return flatten(jsx(MessageBubble, { conversationId: 'chat', side: true, message: selectedMessage, isLast: true, onAnswerNow: () => {} }));
}
const headers = (nodes) => nodes.filter((n) => n?.type === 'Pressable' && typeof n.props.accessibilityState?.expanded === 'boolean' && n.props.accessibilityLabel?.includes(' steps'));

const footerNodes = (nodes) => nodes.filter((n) => n?.props?.dataSet && 'messageFooter' in n.props.dataSet);
const blockNodes = (nodes) => nodes.filter((n) => n?.props?.dataSet && 'messageBlock' in n.props.dataSet);
const footerTime = new Date(2026, 11, 10, 20, 15).getTime();
const fixtureProps = (role, extra = {}) => ({
  conversationId: 'chat', side: true, isLast: true,
  message: { id: 'message', role, status: 'done', createdAt: footerTime, content: [{ type: 'text', text: 'Hello' }] },
  ...extra,
});

test('message date/time matches the reference in local time, including midnight and noon', () => {
  const { formatMessageTime } = named['@/lib/messageFooter'];
  assert.equal(formatMessageTime(footerTime), 'Dec 10, 8:15 PM');
  assert.equal(formatMessageTime(new Date(2026, 0, 1, 0, 5).getTime()), 'Jan 1, 12:05 AM');
  assert.equal(formatMessageTime(new Date(2026, 0, 1, 12, 0).getTime()), 'Jan 1, 12:00 PM');
  for (const at of [NaN, Infinity, -Infinity, 9e20]) assert.equal(formatMessageTime(at), '');
});

test('user messages and completed replies each own one dated footer, including side and remote messages', () => {
  for (const role of ['user', 'assistant']) {
    for (const side of [true, false]) {
      const nodes = flatten(jsx(MessageBubble, fixtureProps(role, { side })));
      assert.equal(blockNodes(nodes).length, 1);
      assert.equal(footerNodes(nodes).length, 1);
      const footer = flatten(footerNodes(nodes)[0]);
      assert.ok(footer.some((n) => n?.type === 'Text' && n.props.children === 'Dec 10, 8:15 PM'));
      assert.ok(footer.some((n) => n?.props?.accessibilityLabel === (role === 'user' ? 'Copy message' : 'Copy reply')));
      assert.ok(blockNodes(nodes)[0].props.children.some((child) => child?.props?.dataSet && 'messageFooter' in child.props.dataSet), 'direct child: one hover boundary');
    }
  }
});

test('memory and skill update links follow their own message hover boundary and stay clickable', () => {
  const props = fixtureProps('assistant');
  props.message.memorySaved = ['A saved preference'];
  props.message.skillSaved = [{ name: 'example-skill', created: false }];
  const nodes = flatten(jsx(MessageBubble, props));
  const links = nodes.filter((n) => n?.type === 'Pressable' && /^(Memory updated:|Skill improved)/.test(n.props.accessibilityLabel));
  assert.equal(links.length, 2);
  for (const link of links) {
    assert.ok('messageFooter' in link.props.dataSet, 'uses the same hover/focus/touch rule as actions');
    assert.equal(typeof link.props.onPress, 'function', 'keeps navigation');
    assert.ok(blockNodes(nodes)[0].props.children.some((child) => child?.props?.accessibilityLabel === link.props.accessibilityLabel), 'direct child of its message');
  }
  props.message.skillSaved[0].created = true;
  const created = flatten(jsx(MessageBubble, props)).find((n) => n?.type === 'Pressable' && n.props.accessibilityLabel === 'Skill learned · example-skill');
  assert.ok('messageFooter' in created.props.dataSet);
});

test('editing and regenerating stay in the footer, while streaming work stays visible outside it', () => {
  const props = fixtureProps('user', { onEdit: () => {} });
  assert.ok(flatten(footerNodes(flatten(jsx(MessageBubble, props)))[0]).some((n) => n?.props?.accessibilityLabel === 'Edit message'));
  assert.ok(!flatten(jsx(MessageBubble, { ...props, busy: true })).some((n) => n?.props?.accessibilityLabel === 'Edit message'));
  const reply = flatten(jsx(MessageBubble, fixtureProps('assistant', { onRegenerate: () => {} })));
  assert.ok(flatten(footerNodes(reply)[0]).some((n) => n?.props?.accessibilityLabel === 'Regenerate reply'));
  const live = render('compact', 'streaming');
  assert.equal(blockNodes(live).length, 1);
  assert.equal(footerNodes(live).length, 0);
  assert.ok(live.some((n) => n?.props?.accessibilityLabel?.endsWith('show steps')));
});

test('native messages never receive web-only hover attributes, and retain dates and controls', () => {
  const NativeBubble = load('src/components/MessageBubble.tsx', {
    ...named, 'react-native': { ...native, Platform: { OS: 'android' } },
  }).MessageBubble;
  for (const role of ['user', 'assistant']) {
    const nodes = flatten(jsx(NativeBubble, fixtureProps(role)));
    assert.equal(footerNodes(nodes).length, 0);
    assert.equal(blockNodes(nodes).length, 0);
    assert.ok(nodes.some((n) => n?.type === 'Text' && n.props.children === 'Dec 10, 8:15 PM'));
    assert.ok(nodes.some((n) => n?.props?.accessibilityLabel === (role === 'user' ? 'Copy message' : 'Copy reply')));
  }
});

test('bubble renders nested summaries for singleton and multi-step runs in every mode', () => {
  for (const mode of modes) {
    const nodes = render(mode);
    const toggles = headers(nodes);
    assert.equal(toggles[0].props.accessibilityState.expanded, mode !== 'compact', mode);
    const summaries = toggles.slice(1);
    assert.equal(summaries.length, mode === 'compact' ? 0 : 2, mode);
    assert.deepEqual(summaries.map((n) => n.props.accessibilityState.expanded), {
      compact: [], normal: [false, false], detailed: [false, true], verbose: [true, true],
    }[mode]);
    assert.equal(nodes.filter((n) => n?.type === 'ToolCall').length, { compact: 0, normal: 0, detailed: 2, verbose: 3 }[mode]);
    assert.ok(nodes.some((n) => n?.type === 'Markdown' && n.props.value === 'Final answer'));
  }
});

test('summary headers toggle independently, steps are indented in every mode, and Detailed follows the current group', () => {
  const states = new Map();
  let active, cursor;
  const react = {
    ...named.react,
    useState(initial) {
      const cells = states.get(active) ?? [];
      states.set(active, cells);
      const index = cursor++;
      if (!(index in cells)) cells[index] = typeof initial === 'function' ? initial() : initial;
      return [cells[index], (value) => { cells[index] = value; }];
    },
  };
  const realHook = load('src/lib/useDisclosure.ts', { './replyDetail': policy, react });
  // Export the internal group only in this in-memory test module; production stays private.
  const { StepGroup } = load('src/components/MessageBubble.tsx', {
    ...named, react, '@/lib/useDisclosure': realHook,
  }, `${bubbleSource}\nexport { StepGroup };`);
  const draw = (id, streaming = true, mode = 'verbose', last = true) => {
    active = id; cursor = 0;
    return flatten(jsx(StepGroup, {
      segs: [{ kind: 'tool', part: tool(id) }], live: false,
      defaultOpen: policy.replyDetail(mode, streaming).summaryOpen(last),
      scope: `${mode}:${streaming}:${mode === 'detailed' ? last : ''}`,
      children: (open) => open ? jsx('ToolCall', { id }) : null,
    }));
  };
  const header = (nodes) => headers(nodes)[0];
  let first = draw('first');
  assert.equal(header(first).props.accessibilityState.expanded, true);
  assert.ok(first.some((n) => n?.type === 'ToolCall'));
  header(first).props.onPress();
  first = draw('first');
  assert.ok(header(first), 'collapsed header remains visible');
  assert.equal(header(first).props.accessibilityState.expanded, false);
  assert.ok(!first.some((n) => n?.type === 'ToolCall'));
  assert.equal(header(draw('second')).props.accessibilityState.expanded, true, 'other groups remain expanded');
  assert.equal(header(draw('first')).props.accessibilityState.expanded, false, 'new tokens do not reopen a user-collapsed group');
  header(first).props.onPress();
  assert.equal(header(draw('first')).props.accessibilityState.expanded, true);
  assert.equal(header(draw('first', false)).props.accessibilityState.expanded, false, 'completion folds the group');

  // The same wrapper indents steps for default-open and manually opened groups in every mode.
  for (const mode of modes) {
    const id = `indent-${mode}`;
    let nodes = draw(id, true, mode);
    if (!header(nodes).props.accessibilityState.expanded) {
      header(nodes).props.onPress();
      nodes = draw(id, true, mode);
    }
    const container = nodes.find((n) => n?.type === 'View' && n.props.style?.paddingLeft > 0);
    assert.equal(container?.props.style.paddingLeft, 22, mode);
    assert.equal(container.props.style.minWidth, 0, 'indented content can shrink on phones');
    assert.ok(container.props.children, 'steps live inside the indentation wrapper');
  }

  let current = draw('current', true, 'detailed', true);
  assert.equal(header(current).props.accessibilityState.expanded, true);
  // Even a user-pinned open choice resets when this stops being the current summary.
  header(current).props.onPress();
  current = draw('current', true, 'detailed', true);
  header(current).props.onPress();
  assert.equal(header(draw('current', true, 'detailed', true)).props.accessibilityState.expanded, true);
  assert.equal(header(draw('current', true, 'detailed', false)).props.accessibilityState.expanded, false);
  assert.equal(header(draw('next', true, 'detailed', true)).props.accessibilityState.expanded, true);
  assert.equal(header(draw('next', false, 'detailed', true)).props.accessibilityState.expanded, false);
});

test('Normal progress notes use answer body styling without a dimming wrapper and still fold on completion', () => {
  const content = [tool('a'), text('<note>Checking **the result**</note>'), tool('b'), text('Final answer')];
  for (const mode of ['normal', 'detailed', 'verbose']) {
    const nodes = render(mode, 'streaming', content);
    const row = nodes.find((n) => n?.type === 'View' && Array.isArray(n.props.children));
    // Both note and answer must be direct Markdown siblings, sharing typography and paragraph spacing.
    const markdown = row.props.children.flat(Infinity).filter((n) => n?.type?.displayName === 'Markdown');
    assert.deepEqual(markdown.map((n) => n.props.value), ['Checking **the result**', 'Final answer'], mode);
    assert.equal(nodes.filter((n) => n?.type === 'ToolCall').length, { normal: 0, detailed: 1, verbose: 2 }[mode]);
  }
  const completed = render('normal', 'done', content);
  assert.ok(!completed.some((n) => n?.type === 'Markdown' && n.props.value === 'Checking **the result**'));
  assert.ok(completed.some((n) => n?.type === 'Markdown' && n.props.value === 'Final answer'));
});

test('collapsed Compact shows the live step, spinner and Answer now, but no step after completion', () => {
  const running = [{ ...tool('a'), status: 'running' }];
  const nodes = render('compact', 'streaming', running);
  assert.equal(headers(nodes)[0].props.accessibilityState.expanded, false);
  assert.ok(nodes.some((n) => n?.type === 'Pressable' && n.props.accessibilityLabel === 'Read file, show steps'));
  assert.ok(nodes.some((n) => n?.type === 'ActivityIndicator'));
  assert.ok(nodes.some((n) => n?.type === 'Pressable' && n.props.accessibilityLabel === 'Answer now'));
  assert.equal(nodes.filter((n) => n?.type === 'ToolCall').length, 0);
  for (const status of ['done', 'error']) {
    const done = render('compact', status, [tool('a'), text('Final answer')]);
    assert.ok(!done.some((n) => n?.type === 'Pressable' && n.props.accessibilityLabel === 'Read file, show steps'));
    assert.ok(!done.some((n) => n?.type === 'Pressable' && n.props.accessibilityLabel === 'Answer now'));
  }
});

test('collapsed Compact follows progress notes and thinking between tool calls', () => {
  const progress = render('compact', 'streaming', [tool('a'), text('<note>Checking the result</note>')]);
  assert.ok(progress.some((n) => n?.type === 'Pressable' && n.props.accessibilityLabel === 'Checking the result, show steps'));
  const waiting = render('compact', 'streaming', [tool('a')]);
  assert.ok(waiting.some((n) => n?.type === 'Pressable' && n.props.accessibilityLabel === 'Thinking…, show steps'));
});

test('images the agent read stay with its steps instead of filling the finished reply', () => {
  const read = { ...tool('shot'), input: { path: 'shots/check.png' }, images: [{ type: 'image', file: 'shot.png' }] };
  for (const mode of modes) {
    const nodes = render(mode, 'done', [read, text('Final answer')]);
    assert.ok(!nodes.some((n) => n?.type === 'ChatImage' || n?.type === 'Image' || n?.type === 'ToolCall'), mode);
    assert.ok(nodes.some((n) => n?.type === 'Markdown' && n.props.value === 'Final answer'), mode);
  }
  const live = render('verbose', 'streaming', [read, text('Final answer')]);
  assert.equal(live.find((n) => n?.type === 'ToolCall')?.props.part, read, 'the step itself still has its images');
});

test('completed bubbles and thought-only replies use the same work collapse rules', () => {
  for (const mode of modes) {
    for (const content of [undefined, [{ type: 'thought', text: 'Consider this', ms: 500 }, text('Final answer')]]) {
      for (const status of ['done', 'error']) {
        const nodes = render(mode, status, content);
        const toggles = headers(nodes);
        assert.equal(toggles[0].props.accessibilityState.expanded, mode === 'verbose', mode);
        assert.ok(toggles.slice(1).every((n) => !n.props.accessibilityState.expanded));
        assert.equal(nodes.filter((n) => n?.type === 'ToolCall').length, 0);
        assert.ok(nodes.some((n) => n?.type === 'Markdown' && n.props.value === 'Final answer'));
      }
    }
  }
});
