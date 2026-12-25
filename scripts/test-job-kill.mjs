import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const read = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function load(source, modules, globals = {}) {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('require', 'exports', ...Object.keys(globals), outputText)((name) => modules[name], exports, ...Object.values(globals));
  return exports;
}

const jobs = load(read('lib/jobs.ts'), {
  '@/store/chats': { useChats: { getState: () => ({ patchTool() {} }) } },
  './devices/timers': { noHold: (t) => (t.unref?.(), t) },
  './tools/observe': { observeWrites() {} },
  './workspace': { workspaceFilesChanged() {} },
});
// The production tool, cut from the tools module, with a shorter wait.
const source = read('lib/tools/index.ts');
const from = source.indexOf('const jobKill: Tool');
const tool = source.slice(from, source.indexOf('\n};\n', from) + 4).replace('const jobKill: Tool', 'export const jobKill');
const { jobKill } = load(tool, {}, { ...jobs, STOP_WAIT_MS: 60, ToolError: Error });

const start = (run) => jobs.startJob({ conversationId: 'c', messageId: 'm', toolId: 't', tool: 'run_shell', label: 'serve', run });
const kill = (job) => jobKill.run({ job_id: job.id }, { conversationId: 'c', signal: new AbortController().signal });

test('job_kill answers once the job has ended', async () => {
  let ended = false;
  const job = start((signal) => new Promise((resolve) => signal.addEventListener('abort', () => setTimeout(() => {
    ended = true;
    resolve({ output: '' });
  }, 20))));
  const { output } = await kill(job);
  assert.equal(ended, true);
  assert.equal(output, `Stopped ${job.id}.`);
  assert.match((await kill(job)).output, /nothing to stop/);
});

test('job_kill says so when the job has not ended in time', async () => {
  let end;
  const job = start(() => new Promise((resolve) => (end = () => resolve({ output: '' }))));
  assert.match((await kill(job)).output, /hasn't ended yet/);
  assert.equal(job.status, 'killed', 'shown as stopped at once all the same');
  end();
  await job.done;
});
