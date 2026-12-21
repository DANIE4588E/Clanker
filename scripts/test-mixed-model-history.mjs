/**
 * What a chat written by several models sends back to each of them.
 *
 * A step's provider-private replay fields — Anthropic thinking blocks, a Gemini thought signature,
 * reasoning that came back in `reasoning_content` or Ollama's `thinking` — mean something only to
 * the endpoint and model that produced them, so buildWire keeps them for a step the asking model
 * wrote and drops them from every other step (`WireOptions.orchestratorSource` against
 * `ToolPart.orchestratorSource`). The calls, their results and their ids always carry over, ids
 * rewritten where the target API reads them differently, and each provider adapter here is run over
 * the result to check the request it would send is one it accepts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import ts from 'typescript';

const here = path.dirname(url.fileURLToPath(import.meta.url));

// The app's own modules a loaded file may import, and what the tests need of them.
const stubs = {
  '@/store/chats': {
    messageText: (m) => m.content.filter((p) => p.type === 'text').map((p) => p.text ?? '').join(''),
    useChats: { getState: () => ({ conversations: {} }) },
  },
  './tools/describe': { describeCall: (name) => name },
  '../storage': { uid: () => 'test-uid' },
  './http': {
    getJson: async () => ({}),
    joinUrl: (base, tail) => `${base}/${tail}`,
    readSSE: async function* () {},
    readLines: async function* () {},
    request: async () => { throw new Error('no network in tests'); },
    streamError: (e) => new Error(typeof e === 'string' ? e : JSON.stringify(e)),
    ProviderError: class extends Error {},
  },
  '@/lib/net': { fetch: (...args) => fetch(...args) },
  '@/store/subscriptionUsage': { useSubscriptionUsage: { getState: () => ({ byAccount: {} }) } },
  '../subscriptions': {},
  './subscriptionRoute': {},
};

/** Loads an app module the way the app's bundler would, real relative imports and all. */
const loaded = new Map();
function loadTs(relative) {
  const file = path.join(here, '..', 'src', 'lib', relative);
  if (loaded.has(file)) return loaded.get(file);
  const exports = {};
  loaded.set(file, exports);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const require = (key) => {
    if (stubs[key]) return stubs[key];
    if (!key.startsWith('.')) return {};
    const base = path.resolve(path.dirname(file), key);
    for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
      if (existsSync(candidate)) return loadTs(path.relative(path.join(here, '..', 'src', 'lib'), candidate));
    }
    return {};
  };
  new Function('exports', 'require', 'module', outputText)(exports, require, { exports });
  return exports;
}

const { buildWire, unitsOf } = loadTs('context.ts');
const { buildAnthropicBody } = loadTs('providers/anthropic.ts');
const { toGemini } = loadTs('providers/gemini.ts');
const { toOpenAI } = loadTs('providers/openai.ts');
const { toOllama } = loadTs('providers/ollama.ts');
const { toCodexInput } = loadTs('providers/codex.ts');

const fx = JSON.parse(readFileSync(path.join(here, 'fixtures', 'mixed-model-chat.json'), 'utf8'));
const SRC = Object.fromEntries(Object.entries(fx.sources).map(([name, pair]) => [name, JSON.stringify(pair)]));
/** Longer than the clip the no-tools summary uses, to show a folded step keeps its whole output. */
const LONG = 'x'.repeat(2400) + '_END_OF_LONG_OUTPUT';

/** The fixture chat, with call sources written the way chat.ts writes them. */
function chatMessages({ tagged = true } = {}) {
  const messages = JSON.parse(JSON.stringify(fx.messages));
  for (const m of messages) {
    for (const p of m.content) {
      if (p.type !== 'tool') continue;
      if (p.output === 'CLAUDE_LONG_OUTPUT') p.output = LONG;
      const source = p.source;
      delete p.source;
      if (source && tagged) p.orchestratorSource = JSON.stringify(source);
    }
  }
  return messages;
}

const readBase64 = async (file) => (file === 'missing.png' ? null : 'PNGBYTES');

/** The history one model is shown, as buildWire returns it. */
const wireFor = (asking, endpointType, { tagged = true, notes } = {}) =>
  buildWire(unitsOf(chatMessages({ tagged })), [], {
    endpointType,
    withTools: true,
    tagged: true,
    readBase64,
    ...(asking ? { orchestratorSource: asking } : {}),
    ...(notes ? { notes } : {}),
  });

const ANTHROPIC_ENDPOINT = {
  id: 'ep-claude',
  name: 'Claude',
  type: 'anthropic',
  baseUrl: 'https://api.anthropic.com',
  models: ['claude-opus-4-8', 'claude-sonnet-5'],
  efforts: { 'claude-opus-4-8': ['low', 'medium', 'high'], 'claude-sonnet-5': ['low', 'medium', 'high'] },
};

const anthropicBody = (messages, model = 'claude-opus-4-8') =>
  buildAnthropicBody({
    endpoint: ANTHROPIC_ENDPOINT,
    model,
    messages,
    system: 'You are Clanker.',
    effort: 'high',
    tools: [{ name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: {} } }],
  });

const CALL_IDS = ['call_ds_read', 'call_gem_run', 'call_old_search', 'toolu_01read', 'toolu_02edit'];

const blocksIn = (body) => body.messages.flatMap((m) => m.content);
const thinkingIn = (body) => blocksIn(body).filter((b) => b.type === 'thinking' || b.type === 'redacted_thinking');

/**
 * Every call the history holds is still there, still under its own id, and answered by exactly one
 * result for that id — the one thing an API always checks.
 */
function assertPaired(where, callIds, resultIds) {
  assert.deepEqual([...callIds].sort(), CALL_IDS, `${where}: the calls`);
  assert.deepEqual([...resultIds].sort(), CALL_IDS, `${where}: each call gets exactly one result`);
}

// ---- the model that wrote a step ---------------------------------------------------------------

test('a step answers the model that wrote it with its thinking blocks, in order and whole', async () => {
  const wire = await wireFor(SRC.claude, 'anthropic');
  const body = anthropicBody(wire);
  const step = body.messages.find((m) => m.content.some((b) => b.type === 'tool_use' && b.id === 'toolu_01read'));
  assert.deepEqual(thinkingIn(body), [
    { type: 'thinking', thinking: 'Claude: read the file before editing it.', signature: 'sig-claude-aaaaaaaa' },
    { type: 'redacted_thinking', data: 'Zm9yIGV5ZXMgb25seQ==' },
  ]);
  // Anthropic takes the blocks of a turn back whole and before the calls they led to: dropping one
  // of them, or sending it after the tool_use, is a 400.
  assert.deepEqual(
    step.content.map((b) => b.type),
    ['thinking', 'redacted_thinking', 'tool_use', 'tool_use']
  );
  const other = body.messages.filter((m) => m !== step && m.role === 'assistant');
  assert.ok(other.every((m) => !m.content.some((b) => b.type === 'thinking' || b.type === 'redacted_thinking')));
});

test('another model on the same endpoint is still another model', async () => {
  // Same endpoint, different model: Claude validates thinking signatures, so Sonnet gets none of
  // Opus's blocks, and the calls and results still come back whole.
  const wire = await wireFor(JSON.stringify(['ep-claude', 'claude-sonnet-5']), 'anthropic');
  const body = anthropicBody(wire, 'claude-sonnet-5');
  assert.deepEqual(thinkingIn(body), []);
  assertPaired(
    'anthropic',
    blocksIn(body).filter((b) => b.type === 'tool_use').map((b) => b.id),
    blocksIn(body).filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id)
  );
  // Nothing of another model's private reasoning reaches the request at all.
  const sent = JSON.stringify(body);
  assert.ok(!sent.includes('thought-signature-gemini'), sent);
  assert.ok(!sent.includes('stale snapshot'), sent);
  // The results themselves are kept, at their full length.
  assert.ok(sent.includes('_END_OF_LONG_OUTPUT'), 'the whole tool output goes back');
});

// ---- OpenAI-compatible servers ------------------------------------------------------------------

test('reasoning goes back only to the model that streamed it, and every call is answered', async () => {
  const wire = await wireFor(SRC.deep, 'openai');
  const sent = wire.flatMap(toOpenAI);
  const withReasoning = sent.filter((m) => 'reasoning_content' in m);
  assert.equal(withReasoning.length, 1);
  assert.equal(withReasoning[0].reasoning_content, 'DeepSeek: the failure is a stale snapshot.');
  assertPaired(
    'openai',
    sent.flatMap((m) => (m.tool_calls ?? []).map((c) => c.id)),
    sent.filter((m) => m.role === 'tool').map((m) => m.tool_call_id)
  );
  // A chat-completions server also wants each answer straight after the turn that asked.
  sent.forEach((m, i) => {
    (m.tool_calls ?? []).forEach((c, j) => {
      assert.equal(sent[i + 1 + j]?.tool_call_id, c.id, `the answer to ${c.id} follows its call`);
    });
  });
  assert.ok(!JSON.stringify(sent).includes('thought-signature-gemini'));
});

test('an OpenAI-compatible model keeps another model’s calls and results but not its reasoning', async () => {
  const wire = await wireFor(SRC.claude, 'openai');
  const sent = wire.flatMap(toOpenAI);
  assert.ok(!sent.some((m) => 'reasoning_content' in m || 'reasoning' in m));
  assertPaired(
    'openai',
    sent.flatMap((m) => (m.tool_calls ?? []).map((c) => c.id)),
    sent.filter((m) => m.role === 'tool').map((m) => m.tool_call_id)
  );
  const sent2 = JSON.stringify(sent);
  assert.ok(sent2.includes('snapshot written last release'));
  assert.ok(sent2.includes('_END_OF_LONG_OUTPUT'));
});

// ---- Gemini: a call it did not sign cannot be offered back ---------------------------------------

test('Gemini replays its own calls with their signature and reads other models’ steps as text', async () => {
  const wire = await wireFor(SRC.gemini, 'gemini');
  const contents = wire.map(toGemini);
  const callParts = contents.flatMap((c) => c.parts.filter((p) => p.functionCall));
  assert.deepEqual(
    callParts.map((p) => [p.functionCall.name, p.thoughtSignature]),
    [['run_shell', 'thought-signature-gemini-bbbbbbbb']]
  );
  // No functionResponse without the call it answers in the turn before it, and no empty turn.
  contents.forEach((c, i) => {
    assert.ok(c.parts.length, `turn ${i} has no parts`);
    const answers = c.parts.filter((p) => p.functionResponse).map((p) => p.functionResponse.name);
    if (!answers.length) return;
    const asked = contents.slice(0, i).flatMap((p) => p.parts.filter((x) => x.functionCall).map((x) => x.functionCall.name));
    assert.deepEqual(answers.filter((n) => !asked.includes(n)), []);
  });
  // The other steps stay in the history as text: calls, arguments, and their full outputs.
  const text = JSON.stringify(contents);
  assert.equal(text.split('[Called read_file:').length - 1, 2);
  assert.ok(text.includes('[Called search_files:'));
  assert.ok(text.includes('_END_OF_LONG_OUTPUT'));
  assert.ok(text.includes('snapshot written last release'));
  assert.ok(text.includes('3 matches'));
  // The step's ref tag and context note keep their place, inside the results as always.
  const notes = { 'a2:s2': { text: 'CONTEXT_NOTE' } };
  const folded = (await wireFor(SRC.geminiOther, 'gemini', { notes })).map(toGemini);
  const withNote = folded.filter((c) => c.parts.some((p) => (p.text ?? '').includes('CONTEXT_NOTE')));
  assert.equal(withNote.length, 1);
  assert.equal(withNote[0].role, 'user');
  assert.match(withNote[0].parts.find((p) => p.text).text, /\[m\d+ · ~\S+ tokens\][\s\S]*CONTEXT_NOTE/);
});

test('a foreign call still brings its output and its image where Gemini needs a signature', async () => {
  // Asked by a model that signed none of these calls, the whole chat goes over as text.
  const wire = await wireFor(SRC.geminiOther, 'gemini');
  const contents = wire.map(toGemini);
  const parts = contents.flatMap((c) => c.parts);
  assert.equal(parts.filter((p) => p.functionCall).length, 0);
  assert.equal(parts.filter((p) => p.functionResponse).length, 0);
  assert.deepEqual(
    parts.flatMap((p) => (p.inline_data ? [p.inline_data] : [])),
    [{ mime_type: 'image/png', data: 'PNGBYTES' }]
  );
  const text = parts.map((p) => p.text ?? '').join('\n');
  assert.ok(text.includes('2 failing'));
  assert.ok(text.includes('[Called run_shell: {"command":"npm test"}]'));
  assert.ok(text.includes('[Result of run_shell]'));
  assert.ok(text.includes('Running the suite.'));
  // Turns stay whole, and a folded step takes exactly the two turns a replayed one does, so the
  // shape of the history doesn't change with who is asking.
  assert.ok(contents.every((c) => c.parts.length));
  const shape = contents.map((c) => c.role);
  const ownShape = (await wireFor(SRC.gemini, 'gemini')).map(toGemini).map((c) => c.role);
  assert.deepEqual(shape, ownShape);
});

// ---- one tagged side is enough --------------------------------------------------------------------

test('untagged history asked by a tagged model keeps its private fields out', async () => {
  // A chat from before calls were tagged, now answered by a tagged model: nothing private is known
  // to belong to it, so nothing is replayed.
  const claude = thinkingIn(anthropicBody(await wireFor(SRC.claude, 'anthropic', { tagged: false })));
  assert.deepEqual(claude, []);
  const openaiSent = (await wireFor(SRC.deep, 'openai', { tagged: false })).flatMap(toOpenAI);
  assert.ok(!openaiSent.some((m) => 'reasoning_content' in m));
  const gemini = (await wireFor(SRC.gemini, 'gemini', { tagged: false })).map(toGemini);
  assert.equal(gemini.flatMap((c) => c.parts.filter((p) => p.functionCall)).length, 0);
  // ...and the work itself still reads the same way it did.
  const text = JSON.stringify(gemini);
  assert.ok(text.includes('2 failing') && text.includes('_END_OF_LONG_OUTPUT'));
});

test('a side chat or subagent reading tagged history is not handed its private fields either', async () => {
  // No orchestratorSource on the request, calls tagged: the asker can't be the one that wrote them.
  const anthropic = thinkingIn(anthropicBody(await wireFor(null, 'anthropic')));
  assert.deepEqual(anthropic, []);
  const openaiSent = (await wireFor(null, 'openai')).flatMap(toOpenAI);
  assert.ok(!openaiSent.some((m) => 'reasoning_content' in m));
  const gemini = (await wireFor(null, 'gemini')).map(toGemini);
  const calls = gemini.flatMap((c) => c.parts.filter((p) => p.functionCall));
  // Only the step whose calls carry no source at all is taken as the asker's own — which is what
  // history from before tagging always looked like, and still does for an untagged asker.
  assert.deepEqual(
    calls.map((p) => [p.functionCall.name, p.thoughtSignature]),
    [['search_files', undefined]]
  );
  const text = JSON.stringify(gemini);
  assert.ok(text.includes('[Called run_shell:'));
  assert.ok(!text.includes('thought-signature-gemini'));
});

test('history and asker both untagged goes over exactly as it did before', async () => {
  const body = anthropicBody(await wireFor(null, 'anthropic', { tagged: false }));
  assert.deepEqual(
    thinkingIn(body).map((b) => b.type),
    ['thinking', 'redacted_thinking']
  );
  const openaiSent = (await wireFor(null, 'openai', { tagged: false })).flatMap(toOpenAI);
  assert.ok(openaiSent.some((m) => m.reasoning_content === 'DeepSeek: the failure is a stale snapshot.'));
  const gemini = (await wireFor(null, 'gemini', { tagged: false })).map(toGemini);
  const replayed = gemini.flatMap((c) => c.parts.filter((p) => p.functionCall));
  assert.equal(replayed.length, CALL_IDS.length);
  assert.deepEqual(
    replayed.filter((p) => p.thoughtSignature).map((p) => p.thoughtSignature),
    ['thought-signature-gemini-bbbbbbbb']
  );
});

// ---- ids and the other adapters -------------------------------------------------------------------

test('every provider still gets each call and its result under the same id', async () => {
  const wire = await wireFor(SRC.claude, 'anthropic');
  const anthropic = anthropicBody(wire);
  assertPaired(
    'anthropic',
    blocksIn(anthropic).filter((b) => b.type === 'tool_use').map((b) => b.id),
    blocksIn(anthropic).filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id)
  );
  const openaiSent = (await wireFor(SRC.claude, 'openai')).flatMap(toOpenAI);
  assertPaired(
    'openai',
    openaiSent.flatMap((m) => (m.tool_calls ?? []).map((c) => c.id)),
    openaiSent.filter((m) => m.role === 'tool').map((m) => m.tool_call_id)
  );
  const codex = toCodexInput(await wireFor(SRC.claude, 'codex'));
  assertPaired(
    'codex',
    codex.filter((i) => i.type === 'function_call').map((i) => i.call_id),
    codex.filter((i) => i.type === 'function_call_output').map((i) => i.call_id)
  );
  // Ollama matches results to calls by name rather than id, so the count is what has to line up.
  const ollama = (await wireFor(SRC.claude, 'ollama')).flatMap(toOllama);
  assert.deepEqual(
    ollama.filter((m) => m.role === 'assistant' && m.tool_calls).flatMap((m) => m.tool_calls.map((c) => c.function.name)).sort(),
    ['edit_file', 'read_file', 'read_file', 'run_shell', 'search_files']
  );
  assert.equal(ollama.filter((m) => m.role === 'tool').length, CALL_IDS.length);
});

test('Ollama’s thinking field goes back only to the model that thought it', async () => {  const step = {
    id: 'r1',
    role: 'assistant',
    status: 'done',
    content: [
      { type: 'thought', text: 'Ollama: I will list the folder.' },
      {
        type: 'tool',
        id: 'call_ol1',
        name: 'run_shell',
        input: { command: 'ls' },
        status: 'done',
        output: 'a  b',
        step: 'so1',
        reasoningField: 'thinking',
        orchestratorSource: JSON.stringify(['ep-ollama', 'qwen3']),
      },
    ],
  };
  const units = unitsOf([step]);
  const base = { endpointType: 'ollama', withTools: true, tagged: false, readBase64 };
  const own = (await buildWire(units, [], { ...base, orchestratorSource: JSON.stringify(['ep-ollama', 'qwen3']) })).flatMap(toOllama);
  assert.deepEqual(own.filter((m) => m.thinking).map((m) => m.thinking), ['Ollama: I will list the folder.']);
  const other = (await buildWire(units, [], { ...base, orchestratorSource: JSON.stringify(['ep-ollama', 'deepseek-r1']) })).flatMap(toOllama);
  assert.ok(!other.some((m) => 'thinking' in m));
  // And reasoning that arrived in a chat-completions field never leaks into Ollama's field either.
  const deepOnOllama = (await wireFor(SRC.claude, 'ollama')).flatMap(toOllama);
  assert.ok(!deepOnOllama.some((m) => 'thinking' in m));
});

test('a tool id the target API cannot read is rewritten on both sides of the call', async () => {
  // Ids are handed out by whoever made the call, and some servers hand out ones Anthropic reads as
  // invalid. The rewrite is the same for the call and its result, so they stay answer and question.
  const call = (id, which, step) => ({ type: 'tool', id, name: 'read_file', input: { p: which }, status: 'done', output: `OUT-${which}`, step });
  const messages = [
    { id: 'u1', role: 'user', status: 'done', content: [{ type: 'text', text: 'read them' }] },
    {
      id: 'a1',
      role: 'assistant',
      status: 'done',
      content: [call('functions.read_file:0', 'one', 's1'), call('functions.read_file#0', 'two', 's1'), call('call_plain_1', 'three', 's1')],
    },
    { id: 'a2', role: 'assistant', status: 'done', content: [call('functions.read_file:0', 'four', 's2')] },
  ];
  const units = unitsOf(messages);
  const base = { withTools: true, tagged: false, readBase64 };
  const body = anthropicBody(await buildWire(units, [], { ...base, endpointType: 'anthropic' }));
  const uses = blocksIn(body).filter((b) => b.type === 'tool_use').map((b) => b.id);
  assert.deepEqual(uses, ['functions_read_file_0', 'functions_read_file_0_1', 'call_plain_1', 'functions_read_file_0']);
  assert.deepEqual(blocksIn(body).filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id), uses);
  assert.ok(uses.every((id) => /^[a-zA-Z0-9_-]{1,256}$/.test(id)), uses.join(','));
  // Each rewritten id still carries the output of its own call.
  const answered = blocksIn(body)
    .filter((b) => b.type === 'tool_result')
    .map((b) => [b.tool_use_id, JSON.stringify(b.content)]);
  assert.deepEqual(answered.map(([id, text]) => [id, text.match(/OUT-\w+/)?.[0]]), [
    ['functions_read_file_0', 'OUT-one'],
    ['functions_read_file_0_1', 'OUT-two'],
    ['call_plain_1', 'OUT-three'],
    ['functions_read_file_0', 'OUT-four'],
  ]);
  // An API that reads a colon keeps the ids exactly as they were stored.
  const openaiSent = (await buildWire(units, [], { ...base, endpointType: 'openai' })).flatMap(toOpenAI);
  assert.deepEqual(
    openaiSent.flatMap((m) => (m.tool_calls ?? []).map((c) => c.id)),
    ['functions.read_file:0', 'functions.read_file#0', 'call_plain_1', 'functions.read_file:0']
  );
  // And a rewrite never lands on an id the request still has to send: `a_b` keeps its own, and the
  // punctuation-only twin of it moves aside.
  const twins = unitsOf([
    {
      id: 'a1',
      role: 'assistant',
      status: 'done',
      content: [call('a:b', 'five', 's1'), call('a_b', 'six', 's1')],
    },
  ]);
  const twinBody = anthropicBody(await buildWire(twins, [], { ...base, endpointType: 'anthropic' }));
  assert.deepEqual(
    blocksIn(twinBody).filter((b) => b.type === 'tool_use').map((b) => b.id),
    ['a_b_1', 'a_b']
  );
});
