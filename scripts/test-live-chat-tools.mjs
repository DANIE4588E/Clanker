// Voice chat's tools (src/lib/live/chatTools.ts): node --test scripts/test-live-chat-tools.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const ts = createRequire(path.join(root, 'package.json'))('typescript');

function load(file, stubs) {
  const source = readFileSync(path.join(root, 'src/lib', file), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  const require = (name) => {
    if (name in stubs) return stubs[name];
    throw new Error(`${file} imports ${name}, which the test doesn't stub`);
  };
  vm.runInThisContext(`(function(require,module,exports){${code}\n})`, { filename: file })(require, module, module.exports);
  return module.exports;
}

const WRITES = new Set(['memory_save', 'calendar_create_event', 'gmail_send', 'whatsapp_send', 'write_file']);
const NAMES = [
  'web_search', 'web_fetch', 'weather_forecast', 'get_location', 'memory_search', 'memory_save', 'read_chat', 'search_files', 'read_file',
  'gmail_read', 'gmail_send', 'whatsapp_send', 'write_file', 'run_shell', 'run_python', 'computer_click', 'phone_tap', 'browser_click', 'spawn_agent',
];
const PARAMS = ['query', 'url', 'start', 'save_as', 'location', 'path', 'pattern', 'message_id', 'save_attachments', 'to', 'subject', 'body', 'send', 'attachments', 'draft_id', 'chat', 'text', 'file'];

function setup({ conversationId = 'c', answer = 'yes', role, mode = 'accept', output = () => 'ok', gate } = {}) {
  const env = { asked: [], ran: [], approved: [], denied: [], off: new Set(), asks: [], answer };
  const waiting = new Map();
  let ids = 0;
  const useAsks = {
    getState: () => ({
      asks: env.asks,
      answer: (id, value) => {
        env.asks = env.asks.filter((a) => a.id !== id);
        waiting.get(id)?.(value);
        waiting.delete(id);
      },
    }),
  };
  const askEverywhere = (ask) =>
    new Promise((resolve) => {
      const id = `ask${++ids}`;
      waiting.set(id, resolve);
      env.asks.push({ ...ask, id });
      env.asked.push(ask);
      if (env.answer !== undefined) setImmediate(() => useAsks.getState().answer(id, env.answer));
    });
  const module = load('live/chatTools.ts', {
    '../agent/bridge': { agentRole: () => role },
    '../agent/policy': load('agent/policy.ts', {}),
    '../commands': { changesThings: (name) => WRITES.has(name) },
    '../devices/tools': { targetsDevice: (call) => /^[a-z-]{2,}:/.test(call.input.path ?? '') },
    '../permissions': {
      PLAN_REFUSAL: 'plan mode',
      chatMode: () => mode,
      approveToolCall: (id) => env.approved.push(id),
      denyToolCall: (id) => env.denied.push(id),
    },
    '../storage': { uid: () => `u${++ids}` },
    '../tools': {
      availableTools: () =>
        NAMES.map((name) => ({ name, description: name, parameters: { type: 'object', properties: Object.fromEntries(PARAMS.map((p) => [p, { type: 'string' }])), required: ['query', 'save_as'] } })),
      toolOn: (name) => !env.off.has(name),
      describeCall: (name) => name,
      executeTool: async (call, ctx) => {
        env.ran.push({ call, ctx });
        gate?.(ctx);
        return { output: output(call) };
      },
    },
    '../whatsapp': { whatsappChats: async () => [{ id: '1@s', name: 'Sam', group: false }] },
    '@/store/asks': { askEverywhere, useAsks },
  });
  const controller = new AbortController();
  const voice = module.voiceTools(conversationId, controller.signal);
  let calls = 0;
  env.run = (name, args = {}, id = `call${++calls}`) => voice.run({ id, name, args });
  env.tools = voice.tools;
  env.stop = () => controller.abort();
  return env;
}

const names = (env) => env.tools.map((t) => t.name);

test('only the safe set is offered; device control, scripts, shell and file writes are not', async () => {
  const env = setup();
  for (const name of ['write_file', 'run_shell', 'run_python', 'computer_click', 'phone_tap', 'browser_click', 'spawn_agent']) {
    assert.ok(!names(env).includes(name), name);
    assert.match(await env.run(name), /^Not done/);
  }
  assert.equal(env.ran.length, 0);
  assert.equal(env.asked.length, 0);
});

test('without a chat, weather and search work unasked and chat-bound tools are left out', async () => {
  const env = setup({ conversationId: null });
  for (const name of ['read_file', 'search_files', 'read_chat', 'memory_save']) assert.ok(!names(env).includes(name), name);
  assert.equal(await env.run('weather_forecast', { location: 'Singapore' }), 'ok');
  assert.equal(await env.run('web_search', { query: 'x' }), 'ok');
  assert.equal(env.asked.length, 0);
  assert.equal(env.ran[0].ctx.conversationId, '');
});

test('arguments left out of voice chat are neither declared nor passed on', async () => {
  const env = setup();
  const fetch = env.tools.find((t) => t.name === 'web_fetch');
  assert.deepEqual(Object.keys(fetch.parameters.properties), ['url', 'start']);
  assert.deepEqual(fetch.parameters.required, []);
  await env.run('web_fetch', { url: 'https://example.com', save_as: 'x' });
  assert.deepEqual(env.ran[0].call.input, { url: 'https://example.com' });
  assert.ok(env.ran[0].ctx.side);
  await env.run('gmail_send', { to: ['a@b.c'], body: 'hi', attachments: ['secret'], draft_id: 'd' });
  assert.deepEqual(env.ran[1].call.input, { to: ['a@b.c'], body: 'hi' });
});

test('writes and private reads ask each time, and a no runs nothing', async () => {
  const env = setup({ answer: 'no' });
  for (const [name, args] of [['gmail_send', { to: 'a@b.c' }], ['gmail_read', { message_id: '1' }], ['memory_save', { text: 'x' }], ['get_location', {}]]) {
    assert.match(await env.run(name, args), /didn’t allow/);
  }
  assert.equal(env.asked.length, 4);
  assert.equal(env.ran.length, 0);
  env.answer = null; // Closed without choosing.
  assert.match(await env.run('gmail_send', {}), /didn’t allow/);
  env.answer = 'yes';
  assert.equal(await env.run('gmail_send', { to: 'a@b.c' }), 'ok');
  assert.equal(await env.run('gmail_send', { to: 'a@b.c' }), 'ok');
  assert.equal(env.asked.length, 7);
});

test('a WhatsApp send names its chat and text, and refuses an unknown chat', async () => {
  const env = setup();
  assert.match(await env.run('whatsapp_send', { chat: '9@s', text: 'hi' }), /isn’t among/);
  assert.equal(env.asked.length, 0);
  assert.equal(await env.run('whatsapp_send', { chat: '1@s', text: 'hello there', file: 'x' }), 'ok');
  assert.match(env.asked[0].message, /To: Sam/);
  assert.match(env.asked[0].message, /hello there/);
  assert.deepEqual(env.ran[0].call.input, { chat: '1@s', text: 'hello there' });
});

test('going online is asked about once something private was read, and for local addresses', async () => {
  const env = setup();
  await env.run('web_fetch', { url: 'http://192.168.0.1/' });
  assert.equal(env.asked.length, 1);
  await env.run('web_fetch', { url: 'https://example.com' });
  assert.equal(env.asked.length, 1);
  await env.run('memory_search', { query: 'x' });
  await env.run('web_fetch', { url: 'https://example.com' });
  await env.run('web_search', { query: 'x' });
  assert.equal(env.asked.length, 4);
});

test('plan mode, paired devices, secret files, oversized asks and background runs are refused', async () => {
  const plan = setup({ mode: 'plan' });
  assert.equal(await plan.run('gmail_send', {}), 'plan mode');
  assert.equal(plan.asked.length, 0);

  const env = setup();
  assert.match(await env.run('read_file', { path: 'pc:C:/x.txt' }), /paired devices/);
  assert.match(await env.run('read_file', { path: 'app/.env.local' }), /passwords or keys/);
  assert.match(await env.run('gmail_send', { body: 'x'.repeat(5000) }), /too long/);
  assert.equal(env.ran.length, 0);

  const grep = setup({ output: () => 'a.ts:1: ok\n.env:2: KEY=abc\nkeys/server.pem:1: zzz' });
  assert.equal(await grep.run('search_files', { pattern: '.' }), 'a.ts:1: ok');

  const run = setup({ role: 'run' });
  assert.deepEqual(run.tools, []);
});

test('a tool turned off during the session no longer runs', async () => {
  const env = setup();
  env.off.add('web_search');
  assert.match(await env.run('web_search', { query: 'x' }), /isn’t available/);
  assert.equal(env.ran.length, 0);
});

test('a call sent twice runs once, and long results are cut', async () => {
  const env = setup({ output: () => 'y'.repeat(20000) });
  const [a, b] = await Promise.all([env.run('web_search', {}, 'same'), env.run('web_search', {}, 'same')]);
  assert.equal(a, b);
  assert.equal(env.ran.length, 1);
  assert.ok(a.length < 12100);
});

test('stopping takes the question down and runs nothing', async () => {
  const env = setup({ answer: undefined });
  const pending = env.run('gmail_send', {});
  await new Promise((r) => setImmediate(r));
  assert.equal(env.asks.length, 1);
  env.stop();
  assert.match(await pending, /^Not done/);
  assert.equal(env.asks.length, 0);
  assert.equal(env.ran.length, 0);
});

test('the chat’s own permission gate is answered through the same dialog', async () => {
  let shown;
  const env = setup({ gate: (ctx) => (shown = ctx.onApproval) });
  await env.run('web_search', {});
  shown({ id: 'gate1', reason: 'why', key: 'k' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(env.asked.length, 1);
  assert.deepEqual(env.approved, ['gate1']);
  env.answer = 'no';
  shown({ id: 'gate2', reason: 'why', key: 'k' });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(env.denied, ['gate2']);
});
