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

// The store's setStudy, as src/store/chats.ts has it: ending study mode remembers it was ended.
const state = {
  conversations: { c: { id: 'c' } },
  setStudy: (id, study) => (state.conversations[id] = { ...state.conversations[id], study, studyOff: study ? undefined : true }),
};
let added = true;
const plugin = { id: 'study' };
const study = load('study.ts', {
  '@/store/chats': { useChats: { getState: () => state } },
  './plugins/catalog': { pluginById: (id) => (id === 'study' ? plugin : undefined), pluginReady: () => added },
});
const tools = load('tools/study.ts', { '../study': study });

const chat = () => state.conversations.c;
const ctx = { conversationId: 'c', callId: 'call1', signal: new AbortController().signal };
const reset = () => {
  state.conversations.c = { id: 'c' };
  added = true;
};

test('the model can turn study mode on, and it says so', async () => {
  reset();
  const { output } = await tools.enterStudyModeTool.run({ reason: 'revising for an exam' }, ctx);
  assert.equal(chat().study.by, 'agent');
  assert.ok(study.isStudying('c'));
  assert.match(output, /revising for an exam/);
  assert.match(output, /context note/);
});

test('turning it on again while on changes nothing', async () => {
  reset();
  study.enterStudyMode('c');
  const { output } = await tools.enterStudyModeTool.run({}, ctx);
  assert.match(output, /already on/);
  assert.equal(chat().study.by, 'user');
});

test('once turned off, only the user turns it back on', async () => {
  reset();
  await tools.enterStudyModeTool.run({}, ctx);
  study.leaveStudyMode('c');
  assert.equal(chat().studyOff, true);
  await assert.rejects(() => tools.enterStudyModeTool.run({}, ctx), /stays off unless the user/);
  assert.ok(!study.isStudying('c'));
  // /study clears it, and a later switch-off by the model counts the same.
  study.enterStudyMode('c');
  assert.equal(chat().studyOff, undefined);
  assert.equal(chat().study.by, 'user');
  await tools.exitStudyModeTool.run({}, ctx);
  assert.ok(!study.isStudying('c'));
  await assert.rejects(() => tools.enterStudyModeTool.run({}, ctx), /stays off/);
});

test('switching it off needs it on', async () => {
  reset();
  await assert.rejects(() => tools.exitStudyModeTool.run({}, ctx), /not on/);
});

test('without the Study plugin neither switch works', async () => {
  reset();
  added = false;
  await assert.rejects(() => tools.enterStudyModeTool.run({}, ctx), /Study plugin/);
  assert.equal(chat().study, undefined);
});

test('the prompt tells the model when to switch only when it can', () => {
  assert.equal(study.studySection(false), study.STUDY_SECTION);
  assert.ok(!study.STUDY_SECTION.includes('enter_study_mode'));
  const switching = study.studySection(true);
  assert.ok(switching.startsWith(study.STUDY_SECTION));
  assert.match(switching, /enter_study_mode/);
  assert.match(switching, /exit_study_mode/);
});
