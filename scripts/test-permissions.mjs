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

// ---- a store with one chat -----------------------------------------------------------------------

const state = {
  conversations: { c: { id: 'c' } },
  patches: [],
  setMode: (id, mode) => (state.conversations[id] = { ...state.conversations[id], mode }),
  grantTool: (id, key) => (state.conversations[id] = { ...state.conversations[id], grants: [...(state.conversations[id].grants ?? []), key] }),
  patchTool: (id, messageId, toolId, patch) => state.patches.push({ messageId, toolId, approval: patch.approval }),
};
let ids = 0;
const CHANGING = new Set(['write_file', 'edit_file', 'move_path', 'delete_path', 'run_shell', 'run_python']);
const stubs = {
  '@/lib/devices/runs': { whereCallRuns: (_name, fn) => fn },
  '@/platform/link': { engineSync: (_name, fn) => fn },
  '@/store/chats': { useChats: { getState: () => state } },
  './agent/bridge': { agentRole: () => undefined, deferCall: () => undefined, threadAsk: () => null },
  './agent/policy': { askText: (title) => title },
  './commands': { changesThings: (name) => CHANGING.has(name) },
  './notifications': { notifyQuestion: async () => {} },
  './storage': { uid: () => `u${++ids}` },
};
const permissions = load('permissions.ts', stubs);

const chat = () => state.conversations.c;
const reset = () => {
  state.conversations.c = { id: 'c' };
  state.patches = [];
};
const gate = (name, input, callId = 'call1', messageId = 'm1') => {
  const controller = new AbortController();
  return {
    done: permissions.gateToolCall({ id: callId, name, input }, { conversationId: 'c', messageId, signal: controller.signal }),
    abort: () => controller.abort(),
  };
};

// ---- modes ---------------------------------------------------------------------------------------

test('a chat defaults to Accept edits, and the cycle goes accept → auto → plan', () => {
  reset();
  assert.equal(permissions.chatMode('c'), 'accept');
  assert.equal(permissions.nextMode('accept'), 'auto');
  assert.equal(permissions.nextMode('auto'), 'plan');
  assert.equal(permissions.nextMode('plan'), 'accept');
  state.setMode('c', 'plan');
  assert.equal(permissions.chatMode('c'), 'plan');
});

test('plan mode refuses anything that changes something and lets the rest through', () => {
  reset();
  assert.deepEqual(permissions.decideToolPermission('write_file', {}, 'plan', []), { block: permissions.PLAN_REFUSAL });
  assert.deepEqual(permissions.decideToolPermission('run_shell', { command: 'ls' }, 'plan', []), { block: permissions.PLAN_REFUSAL });
  assert.equal(permissions.decideToolPermission('read_file', {}, 'plan', []), 'allow');
  assert.equal(permissions.decideToolPermission('web_search', {}, 'plan', []), 'allow');
});

// ---- risky commands --------------------------------------------------------------------------------

test('the risky check catches deletions, kills and system changes on both shells', () => {
  for (const [command, key] of [
    ['rm -rf build', 'rm'],
    ['sudo rm /tmp/x', 'rm'],
    ['git status && rm secret.txt', 'rm'],
    ['del C:\\temp\\*', 'del'],
    ['Remove-Item -Recurse reports', 'remove-item'],
    ['powershell -Command "Remove-Item C:\\x"', 'remove-item'],
    ['taskkill /F /IM node.exe', 'taskkill'],
    ['Stop-Process -Name node', 'stop-process'],
    ['reg delete HKCU\\Software\\X', 'reg'],
    ['chmod 777 file', 'chmod'],
    ['net stop wuauserv', 'net'],
    ['npx rimraf node_modules', 'rimraf'],
  ])
    assert.equal(permissions.riskyCommand(command), key, command);
  for (const command of [
    'git push origin main',
    'npm run test:planning',
    'ls -la | grep plan',
    'python -c "print(1)"',
    'node scripts/desktop.mjs dev',
  ])
    assert.equal(permissions.riskyCommand(command), null, command);
});

test('accept asks about risky commands only; auto asks about nothing; grants stick', () => {
  reset();
  const ask = permissions.decideToolPermission('run_shell', { command: 'rm -rf build' }, 'accept', []);
  assert.equal(ask.ask.key, 'rm');
  assert.equal(permissions.decideToolPermission('run_shell', { command: 'rm -rf build' }, 'accept', ['rm']), 'allow');
  assert.equal(permissions.decideToolPermission('run_shell', { command: 'git push' }, 'accept', []), 'allow');
  assert.equal(permissions.decideToolPermission('write_file', { path: 'a' }, 'accept', []), 'allow');
  assert.equal(permissions.decideToolPermission('run_shell', { command: 'rm x' }, 'auto', []), 'allow');
  assert.equal(permissions.decideToolPermission('run_shell', {}, 'accept', []), 'allow');
});

// ---- asking --------------------------------------------------------------------------------------

test('a risky command waits, shows its ask on the call, and runs when allowed once', async () => {
  reset();
  const { done } = gate('run_shell', { command: 'rm -rf build' });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(state.patches.at(-1), { messageId: 'm1', toolId: 'call1', approval: { reason: 'This command looks hard to undo (rm).', key: 'rm' } });
  permissions.approveToolCall('call1', 'once');
  assert.equal(await done, undefined);
  assert.deepEqual(state.patches.at(-1), { messageId: 'm1', toolId: 'call1', approval: undefined });
  assert.equal(chat().grants, undefined);
});

test('allowing always grants the command to the chat, and the ask is cleared', async () => {
  reset();
  const { done } = gate('run_shell', { command: 'rm -rf build' }, 'call2');
  await new Promise((r) => setImmediate(r));
  permissions.approveToolCall('call2', 'always');
  assert.equal(await done, undefined);
  assert.deepEqual(chat().grants, ['rm']);
  // The next risky call of the same command runs without asking.
  assert.equal(await gate('run_shell', { command: 'rm x' }, 'call3').done, undefined);
  assert.equal(state.patches.filter((p) => p.approval).length, 1);
});

test('denying refuses the call with an output the model can act on', async () => {
  reset();
  const { done } = gate('run_shell', { command: 'del x' }, 'call4');
  await new Promise((r) => setImmediate(r));
  permissions.denyToolCall('call4');
  const outcome = await done;
  assert.equal(outcome.isError, true);
  assert.match(outcome.output, /didn’t approve/);
});

test('stopping the reply rejects a waiting approval, and the ask goes off the call', async () => {
  reset();
  const { done, abort } = gate('run_shell', { command: 'rm x' }, 'call5');
  await new Promise((r) => setImmediate(r));
  abort();
  await assert.rejects(() => done, /Stopped/);
  assert.deepEqual(state.patches.at(-1), { messageId: 'm1', toolId: 'call5', approval: undefined });
});

test('plan mode refuses at the gate without waiting', async () => {
  reset();
  state.setMode('c', 'plan');
  const outcome = await gate('write_file', { path: 'a' }, 'call6').done;
  assert.equal(outcome.isError, true);
  assert.equal(outcome.output, permissions.PLAN_REFUSAL);
  assert.equal(state.patches.length, 0);
});

test('a choice made before the call starts is kept for it', async () => {
  reset();
  permissions.approveToolCall('early1', 'once');
  assert.equal(await gate('run_shell', { command: 'rm x' }, 'early1').done, undefined);
});

test('a subagent’s ask shows where it keeps its calls, and two with the same call id are answered apart', async () => {
  reset();
  const shown = [[], []];
  const [a, b] = shown.map((list) =>
    permissions.gateToolCall(
      { id: 'call_0', name: 'run_shell', input: { command: 'rm x' } },
      { conversationId: 'c', messageId: 'm1', signal: new AbortController().signal, onApproval: (ask) => list.push(ask) }
    )
  );
  await new Promise((r) => setImmediate(r));
  assert.notEqual(shown[0][0].id, shown[1][0].id);
  // Nothing goes on the reply's own calls, where no card would find it.
  assert.equal(state.patches.length, 0);
  permissions.denyToolCall(shown[1][0].id);
  permissions.approveToolCall(shown[0][0].id, 'once');
  assert.equal(await a, undefined);
  assert.equal((await b).isError, true);
  assert.deepEqual([shown[0].at(-1), shown[1].at(-1)], [undefined, undefined]);
});

test('a caller with nowhere to ask is refused rather than left waiting', async () => {
  reset();
  const ctx = { conversationId: 'c', messageId: 'run1', signal: new AbortController().signal, unattended: true };
  const outcome = await permissions.gateToolCall({ id: 'w', name: 'run_shell', input: { command: 'rm x' } }, ctx);
  assert.equal(outcome.isError, true);
  assert.match(outcome.output, /Auto mode/);
  assert.equal(await permissions.gateToolCall({ id: 'x', name: 'run_shell', input: { command: 'ls' } }, ctx), undefined);
  assert.equal(state.patches.length, 0);
});

test('a subagent’s waiting command counts as the reply waiting, however deep the agent is', () => {
  const { approvalsIn, pendingApprovals, waitingOn } = load('chatIndex.ts', {});
  const call = { type: 'tool', id: 'x', name: 'run_shell', input: {}, status: 'running', approval: { reason: 'r', key: 'rm', id: 'ask' } };
  const agent = (description, content, status = 'running') => ({ type: 'tool', id: description, name: 'spawn_agent', input: {}, status: 'done', agent: { description, status, content } });
  const content = [agent('outer', [agent('inner', [call])])];
  assert.deepEqual(approvalsIn(content), [{ part: call, from: 'inner' }]);
  assert.equal(waitingOn([{ role: 'assistant', status: 'streaming', content }]), 'confirm');
  assert.deepEqual(approvalsIn([agent('gone', [call], 'stopped')]), []);
  // The reply that started the agent has finished and another is reviewing: still waiting.
  const later = [{ role: 'assistant', status: 'done', content }, { role: 'user', content: [] }, { role: 'assistant', status: 'streaming', content: [] }];
  assert.equal(waitingOn(later), 'confirm');
  assert.deepEqual(pendingApprovals(later), [{ part: call, from: 'inner' }]);
  assert.deepEqual(pendingApprovals(later.slice(0, 1)), []);
});
