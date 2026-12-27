// Passwords and one-time codes the agent types: only what the user wrote in the chat goes in, and it
// isn't shown back. Run with `node --test scripts/test-typing-secrets.mjs`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const PASSWORD = 'Tr0ub4dor&3-made-up';

/** The real module, with its imports taken from `stubs`; one it asks for that isn't there throws. */
function load(file, stubs = {}) {
  const code = readFileSync(new URL(`../src/lib/${file}.ts`, import.meta.url), 'utf8');
  const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const module = { exports: {} };
  const need = (name) => {
    if (name in stubs) return stubs[name];
    throw new Error(`${file} imports ${name}, which has no stub`);
  };
  Function('module', 'exports', 'require', js)(module, module.exports, need);
  return module.exports;
}

const say = (text, extra = {}) => ({ id: 'u', role: 'user', content: [{ type: 'text', text }], ...extra });
const messageText = (m) => m.content.filter((p) => p.type === 'text').map((p) => p.text).join('');
function chatOf(...messages) {
  const state = { conversations: { c: { messages } }, updateMessage() {} };
  return { messageText, useChats: { getState: () => state } };
}
const credentials = (...messages) =>
  load('credentials', { '@/store/chats': chatOf(...messages), './tools/questions': load('tools/questions') });

test('only the words the user wrote count as given', () => {
  const given = (text, ...messages) => credentials(...messages).givenByUser('c', text);
  assert.ok(given(PASSWORD, say(`log in, the password is ${PASSWORD}.`)));
  assert.ok(!given('hunter22', say(`the password is ${PASSWORD}`)));
  assert.ok(!given('dor', say(`the password is ${PASSWORD}`)), 'part of a longer word');
  assert.ok(!given(PASSWORD, { role: 'assistant', content: [{ type: 'text', text: PASSWORD }] }), 'the model said it');
  for (const auto of ['goal', 'agents', 'board', 'swarm']) assert.ok(!given(PASSWORD, say(PASSWORD, { auto })), auto);
  assert.ok(given(PASSWORD, say(PASSWORD, { auto: 'schedule' })));
  assert.ok(!credentials(say(PASSWORD)).givenByUser(null, PASSWORD), 'no chat to read');
});

test('an answer to a question counts, and the question the model wrote does not', () => {
  const ask = (output, questions) => ({ role: 'assistant', content: [{ type: 'tool', name: 'ask_user', input: { questions }, output }] });
  const one = [{ question: 'Is it guess-1234?' }];
  const reply = ask('The user answered:\n\nIs it guess-1234?\nAnswer: No, it is real-5678', one);
  assert.ok(credentials(reply).givenByUser('c', 'real-5678'));
  assert.ok(!credentials(reply).givenByUser('c', 'guess-1234'));
});

test('one box per character takes only characters of a code the user gave', () => {
  const { givenCodeChar } = credentials(say('the code is 482913'));
  assert.ok(givenCodeChar('c', '9'));
  assert.ok(!givenCodeChar('c', '7'));
  assert.ok(!givenCodeChar('c', 'o'), 'an ordinary word is not a code');
});

async function reviewPrompt(calls, { request = 'Log me in', reply = 'Done' } = {}) {
  let prompt = '';
  const chats = chatOf(say(request), { id: 'r', role: 'assistant', content: [...calls, { type: 'text', text: reply }] });
  const review = load('skills/review', {
    '@/store/chats': chats,
    '@/store/settings': { resolveTaskModel: () => null, thinkingEffort: () => undefined, useSettings: { getState: () => ({ endpoints: [] }) } },
    '@/store/skills': { enabledSkills: () => [], useSkills: { getState: () => ({ skills: {} }) } },
    '../providers': { getAdapter: () => ({ stream: async (r) => { prompt = r.messages[0].text; r.onToken('{"action":"none"}'); } }) },
    '../storage': { apiKeys: {} },
    '../tools/deferred': load('tools/deferred'),
    '../tools/describe': { describeCall: (name) => name },
    './index': { skillsLearn: () => true, offeredSkills: () => [], foundSkills: () => [] },
  });
  await review.reviewSkills('c', 'r', { id: 'e', type: 'openai' }, undefined, 'm');
  assert.match(prompt, /<steps>/);
  return prompt;
}
const call = (name, input, output = 'ok') => ({ type: 'tool', id: 'x', name, input, output, status: 'done' });

test('the skill review never sees typed text, however the call was written', async () => {
  for (const c of [
    call('browser_type', { ref: 1, text: PASSWORD }),
    call('phone_type', { text: PASSWORD }),
    call('computer_batch', { actions: [{ action: 'key', combo: 'tab' }, { action: 'type', text: PASSWORD }] }, `Echo ${PASSWORD}`),
    call('computer_batch', { actions: JSON.stringify([{ action: 'type', text: PASSWORD }]) }),
    call('tool_call', { name: 'computer_batch', arguments: { actions: [{ action: 'type', text: PASSWORD }] } }),
    call('tool_call', { name: 'browser_type', arguments: { ref: 1, text: PASSWORD } }),
    call('tool_call', { name: 'browser_type', arguments: JSON.stringify({ text: PASSWORD }) }),
    call('tool_call', { name: 'browser_type', text: PASSWORD }),
    call('tool_call', { name: 'browser_type', arguments: `{"text": "${PASSWORD}` }),
  ]) {
    const prompt = await reviewPrompt([c]);
    assert.ok(!prompt.includes(PASSWORD), JSON.stringify(c.input));
    assert.match(prompt, /typed text/);
  }
});

test('typed text is masked where it repeats, even across the point a text is cut', async () => {
  const typed = call('browser_type', { text: PASSWORD }, `Typed. The page says ${PASSWORD}`);
  // The request and reply are cut at 3000 characters: here, in the middle of the password.
  const pad = 'x'.repeat(2990);
  const prompt = await reviewPrompt([typed], { request: `${pad} ${PASSWORD}`, reply: `${pad} ${PASSWORD}` });
  assert.ok(!prompt.includes(PASSWORD.slice(0, 6)));
  const other = await reviewPrompt([call('browser_click', { ref: 3, text: 'kept as it is' })]);
  assert.match(other, /kept as it is/);
});

/** The real browser tools over a page whose fields are described by `field`. */
function browser(field, ...messages) {
  const sent = [];
  const page = {
    pageScript: (fn) => fn,
    readAnswer: (v) => v,
    formatSnapshot: () => 'SNAPSHOT',
  };
  const invoke = async (command, args) => {
    if (command === 'browser_state') return { 'browser-t': { url: 'https://example.com', loading: false } };
    if (command === 'browser_cdp') return void sent.push({ method: args.method, ...JSON.parse(args.params) }) ?? '{}';
    if (command !== 'browser_eval') return undefined;
    if (args.script === 'snapshot') return { url: 'https://example.com', title: 'T' };
    return { x: 1, y: 1, name: 'Field', submits: '', tag: 'INPUT', type: 'text', editable: true, ...field };
  };
  const chats = chatOf(...messages);
  const board = { drivenTab: () => ({ id: 't', url: 'https://example.com' }), patchDriven() {} };
  const { BROWSER_TOOLS } = load('tools/browser', {
    '@/lib/attachments': {},
    '@/lib/browser/page': page,
    '@/lib/computer/policy': { isConsequential: () => false },
    '@/lib/permissions': { chatMode: () => 'auto' },
    '@/lib/storage': { uid: () => 'id' },
    '@/platform/desktop': { desktopConfig: () => ({ os: 'windows' }) },
    '@/platform/tauri': { invoke },
    '@/lib/credentials': credentials(...messages),
    '@/store/chats': chats,
    '@/store/workbench': { useWorkbench: { getState: () => board } },
  });
  const run = (name, input) =>
    BROWSER_TOOLS.find((t) => t.name === name).run(input, { conversationId: 'c', signal: new AbortController().signal });
  return { run, sent };
}

test('browser_type fills a password the user gave, and does not repeat it', async () => {
  const { run, sent } = browser({ secret: true, type: 'password' }, say(`password: ${PASSWORD}`));
  const { output } = await run('browser_type', { ref: 1, text: PASSWORD });
  assert.deepEqual(sent, [{ method: 'Input.insertText', text: PASSWORD }]);
  assert.ok(!output.includes(PASSWORD));
  assert.match(output, /Typed the password\/code/);
});

test('browser_type refuses guesses and card details, and leaves other fields alone', async () => {
  const guess = browser({ secret: true }, say('log in please'));
  await assert.rejects(guess.run('browser_type', { ref: 1, text: PASSWORD }), /never gave/);
  await assert.rejects(guess.run('browser_key', { key: 'a' }), /browser_type/);
  await assert.rejects(browser({ payment: true }, say('123')).run('browser_type', { ref: 1, text: '123' }), /card details/);
  await assert.rejects(browser({}, say('4111 1111 1111 1111')).run('browser_type', { ref: 1, text: '4111 1111 1111 1111' }), /card number/);
  for (const { sent } of [guess]) assert.deepEqual(sent, []);
  const plain = browser({ secret: false }, say('search for cats'));
  assert.match((await plain.run('browser_type', { ref: 1, text: 'tabby' })).output, /Typed “tabby”/);
});

/** The real phone tools over one screen. */
function phone(elements, ...messages) {
  const calls = [];
  const native = {
    isEnabled: () => true,
    keepAwake: async () => {},
    setOverlay: async () => {},
    screen: async () => (calls.push('screen'), { appLabel: 'App', package: 'app', width: 1, height: 1, truncated: false, elements }),
    type: async (index, text) => (calls.push(`type ${index} ${text}`), `Typed ${text.length} characters.`),
  };
  const exports = load('tools/phone', {
    'react-native': { AppRegistry: { registerHeadlessTask() {} }, Platform: { OS: 'android' } },
    '../../../modules/clanker-phone': { ClankerPhone: native },
    '../attachments': {},
    '../credentials': credentials(...messages),
  });
  const tools = Object.values(exports).flat().filter((t) => t?.run);
  const run = (name, input = {}) => tools.find((t) => t.name === name).run(input, { conversationId: 'c', signal: new AbortController().signal });
  return { run, calls };
}
const el = (index, flags, text = '') => ({ index, cls: 'EditText', text, desc: '', hint: '', id: '', x: 1, y: 1, flags });
const LOGIN = [el(1, ['edit']), el(2, ['edit', 'password', 'focused'], 'secret-on-screen'), el(3, ['click'])];

test('phone_type puts only what the user gave into a password field', async () => {
  const none = phone(LOGIN, say('log in'));
  const { output } = await none.run('phone_screen');
  assert.ok(!output.includes('secret-on-screen'));
  assert.match(output, /password, filled/);
  // By number, by focus, by a box that may lead to it, and by a number the listing doesn't have.
  for (const element of [2, undefined, 3, 99]) await assert.rejects(none.run('phone_type', { element, text: PASSWORD }), /never gave/, String(element));
  await assert.rejects(none.run('phone_type', { element: 1, text: '4111111111111111' }), /card number/);
  assert.deepEqual(none.calls, ['screen']);
  await none.run('phone_type', { element: 1, text: 'dani' });
  assert.deepEqual(none.calls, ['screen', 'type 1 dani', 'screen'], 'the screen is not read again before typing');

  const given = phone(LOGIN, say(`it is ${PASSWORD}`));
  await given.run('phone_screen');
  const typed = await given.run('phone_type', { element: 2, text: PASSWORD });
  assert.equal(given.calls[1], `type 2 ${PASSWORD}`);
  assert.ok(!typed.output.includes(PASSWORD));
});

test('phone_type is not held up on a screen with no password field', async () => {
  const { run, calls } = phone([el(1, ['edit']), el(3, ['click'])], say('search'));
  await run('phone_screen');
  await run('phone_type', { element: 3, text: 'cats' });
  assert.equal(calls[1], 'type 3 cats');
});
