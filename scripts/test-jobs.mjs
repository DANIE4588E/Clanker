// Slow commands moving to the background, and what a chat is told of its jobs, on a clock of our own.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { mock } from 'node:test';
import ts from 'typescript';

const MIN = 60_000;
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function setup(t) {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  t.after(() => mock.timers.reset());
  const modules = {
    '@/store/chats': { useChats: { getState: () => ({ patchTool() {} }) } },
    './devices/timers': { noHold: (x) => x },
    './tools/observe': { observeWrites() {} },
    './workspace': { workspaceFilesChanged() {} },
  };
  const { outputText } = ts.transpileModule(readFileSync(new URL('../src/lib/jobs.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const jobs = {};
  new Function('require', 'exports', outputText)((name) => modules[name], jobs);
  let news = 0;
  jobs.onJobNews(() => news++);
  // In steps, so what the ticks start gets to finish.
  const pass = async (ms) => {
    for (; ms > 0; ms -= 15_000) { mock.timers.tick(Math.min(ms, 15_000)); await settle(); }
  };
  const command = () => {
    let end, signal;
    const run = (s) => ((signal = s), new Promise((resolve) => (end = (output = 'built', isError) => resolve({ output, isError }))));
    return { run, end: (...a) => end(...a), get aborted() { return signal.aborted; } };
  };
  const opts = (run, peek) => ({ conversationId: 'c', messageId: 'm', toolId: 't', tool: 'run_shell', label: 'build', run, peek });
  return { ...jobs, pass, command, opts, get news() { return news; } };
}

test('reminders come at 5, 10 and 20 minutes, then every 30', (t) => {
  const { nextReminder } = setup(t);
  const at = [];
  for (let age = 0; at.length < 6; age = at.at(-1) * MIN) at.push(nextReminder(age) / MIN);
  assert.deepEqual(at, [5, 10, 20, 50, 80, 110]);
});

test('a quick command just returns', async (t) => {
  const j = setup(t);
  const c = j.command();
  const r = j.runOrMove(j.opts(c.run), 2 * MIN, new AbortController().signal);
  await j.pass(MIN);
  c.end('hi');
  assert.deepEqual(await r, { outcome: { output: 'hi', isError: undefined } });
  assert.equal(j.jobsOf('c').length, 0);
});

test('a slow one moves to the background, and the reply ending no longer stops it', async (t) => {
  const j = setup(t);
  const c = j.command();
  const reply = new AbortController();
  const r = j.runOrMove(j.opts(c.run, async () => ({ stdout: 'step 1\n', stderr: '', quietMs: 10 })), 2 * MIN, reply.signal);
  await j.pass(2 * MIN);
  const { job } = await r;
  assert.equal(job.status, 'running');
  assert.equal(job.latest.text, 'step 1');
  assert.match(j.describeJob(job), /running for 2m 0s/, 'timed from when the command began');
  reply.abort();
  assert.equal(c.aborted, false);
  c.end();
  await settle();
  assert.equal(j.news, 1);
  const text = j.takeJobNews('c');
  assert.match(text, /done after 2m 0s/);
  assert.match(text, /```\nbuilt\n```/);
  assert.equal(job.collected, true, 'its whole output was in the message');
  assert.equal(j.takeJobNews('c'), null);
});

test('stopping before then ends the command and makes no job', async (t) => {
  const j = setup(t);
  const c = j.command();
  const reply = new AbortController();
  const r = j.runOrMove(j.opts(c.run), 2 * MIN, reply.signal);
  await j.pass(MIN);
  reply.abort();
  assert.equal(c.aborted, true);
  c.end('stopped', true);
  assert.equal((await r).outcome.output, 'stopped');
  assert.equal(j.jobsOf('c').length, 0);
});

test('moving is never refused for having too many jobs', async (t) => {
  const j = setup(t);
  for (let i = 0; i < 4; i++) j.startJob(j.opts(j.command().run));
  assert.throws(() => j.startJob(j.opts(j.command().run)), /already running/);
  const r = j.runOrMove(j.opts(j.command().run), 2 * MIN, new AbortController().signal);
  await j.pass(2 * MIN);
  assert.ok((await r).job);
});

test('a running job is news on schedule, and what the context note said is not', async (t) => {
  const j = setup(t);
  const job = j.startJob(j.opts(j.command().run, async () => ({ stdout: 'tick', stderr: '', quietMs: 0 })));
  await j.pass(4 * MIN);
  assert.equal(j.takeJobNews('c'), null);
  await j.pass(MIN);
  assert.match(j.takeJobNews('c'), /Its latest output:[\s\S]*tick[\s\S]*still running/);
  assert.equal(j.takeJobNews('c'), null);
  await j.pass(4 * MIN);
  j.markTold([job]);
  await j.pass(MIN);
  assert.ok(j.takeJobNews('c'), '10 minutes');
  await j.pass(3 * MIN);
  assert.equal(j.takeJobNews('c'), null);
});

test('the 5-minute reminder of a silent job also covers its silence', async (t) => {
  const j = setup(t);
  const wrote = Date.now() + 2000;
  j.startJob(j.opts(j.command().run, async () => ({ stdout: 'x', stderr: '', quietMs: Math.max(0, Date.now() - wrote) })));
  await j.pass(5 * MIN);
  assert.ok(j.takeJobNews('c'));
  await j.pass(4 * MIN);
  assert.equal(j.takeJobNews('c'), null);
});

test('one that goes quiet between reminders is flagged once', async (t) => {
  const j = setup(t);
  const wrote = Date.now() + 7 * MIN;
  j.startJob(j.opts(j.command().run, async () => ({ stdout: 'x', stderr: '', quietMs: Math.max(0, Date.now() - wrote) })));
  await j.pass(10 * MIN);
  assert.ok(j.takeJobNews('c'));
  await j.pass(2 * MIN);
  assert.match(j.takeJobNews('c'), /no output for 5m 0s/);
  await j.pass(5 * MIN);
  assert.equal(j.takeJobNews('c'), null);
});

test('stopped jobs, collected ones and those of a dropped version of the chat are not news', async (t) => {
  const j = setup(t);
  const [a, b, c] = [j.command(), j.command(), j.command()];
  const stopped = j.startJob(j.opts(a.run));
  j.killJob(stopped.id);
  a.end();
  const read = j.startJob(j.opts(b.run));
  read.collected = true;
  b.end();
  j.startJob({ ...j.opts(c.run), messageId: 'gone' });
  c.end();
  await settle();
  assert.equal(j.takeJobNews('c', (id) => id !== 'gone'), null);
});

test('long output is cut to its end and stays to be collected', async (t) => {
  const j = setup(t);
  const c = j.command();
  const job = j.startJob(j.opts(c.run));
  c.end('a'.repeat(9000) + '```\nlast line', true);
  await settle();
  const text = j.takeJobNews('c');
  assert.match(text, /job_output has it all/);
  assert.match(text, /\n````\n…a+```\nlast line\n````/, 'fenced past the fence in it');
  assert.ok(text.length < 5000);
  assert.equal(job.collected, false);
});
