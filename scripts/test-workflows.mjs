import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeDevice } from './devices.mjs';

const d = makeDevice('Workflow tests');
const { parseArgs } = d.use('@/lib/workflows/inputs');
const w = d.use('@/lib/workflows/template').releaseTemplate('release');

test('workflow skill is discoverable without auto-learning and respects disable and deletion', async () => {
  const client = makeDevice('Workflow skill');
  const { installWorkflowSkill, WORKFLOW_SKILL: name } = client.use('@/lib/skills/workflowCreation');
  const { useSkills, enabledSkills } = client.use('@/store/skills');
  const { agentSystemPrompt } = client.use('@/lib/tools/prompt');
  const { executeTool } = client.use('@/lib/tools');
  client.use('@/store/settings').useSettings.setState({ skillsAuto: false });
  const conversationId = client.use('@/store/chats').useChats.getState().create('test', 'test');
  installWorkflowSkill();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(enabledSkills().some((s) => s.name === name));
  assert.match(agentSystemPrompt(), /load workflow-creation with skill_view/);
  const result = await executeTool({ name: 'skill_view', id: 'view', input: { name } },
    { conversationId, signal: new AbortController().signal });
  assert.match(result.output, /fresh context/);
  assert.match(result.output, /FAILED:/);
  useSkills.getState().setEnabled(name, false);
  installWorkflowSkill();
  assert.doesNotMatch(agentSystemPrompt(), /workflow-creation/);
  client.use('@/lib/skills').deleteSkill(name);
  client.use('@/lib/storage').flushJsonStorage();
  const restarted = makeDevice('Restart', { disk: client.storage });
  restarted.use('@/lib/skills/workflowCreation').installWorkflowSkill();
  await new Promise((resolve) => setImmediate(resolve));
  const state = restarted.use('@/store/skills').useSkills.getState();
  assert.equal(state.workflowSkillSeeded, true);
  assert.equal(state.skills[name], undefined);
});

test('workflow skill does not replace an existing user skill', () => {
  const client = makeDevice('Existing library');
  const { installWorkflowSkill, WORKFLOW_SKILL: name } = client.use('@/lib/skills/workflowCreation');
  const { saveSkill, buildSkillMd, readSkillMd } = client.use('@/lib/skills');
  const skillMd = buildSkillMd(name, 'My workflow advice', 'Custom instructions');
  saveSkill({ skillMd, source: 'user' });
  installWorkflowSkill();
  assert.equal(readSkillMd(name), skillMd);
});

test('slash input forms, reserved names and validation', () => {
  // Inputs are plain text: shorthand like beta34 reaches the steps as typed, for the agent to read.
  assert.equal(parseArgs(w, 'beta34, dev').version, 'beta34');
  assert.equal(parseArgs(w, 'branch=dev').version, '');
  assert.equal(parseArgs(w, '').branch, '');
  assert.equal(parseArgs({ ...w, inputs: [] }, 'hello, there').prompt, 'hello, there');
  assert.equal(parseArgs(w, 'branch=the dev branch').branch, 'the dev branch');
  assert.throws(() => parseArgs(w, 'branch=foo, branch=bar'));
  assert.throws(() => parseArgs({ ...w, slug: 'plan' }, ''));
});

test('trust is local to an executable revision; stale approvals are rejected', async () => {
  const { saveWorkflow, revision } = d.use('@/lib/workflows/library');
  const { launchWorkflow, reviewRun } = d.use('@/lib/workflows/launch');
  const { useFlowHistory } = d.use('@/store/workflows');
  const saved = saveWorkflow(w);
  const key = revision(saved);
  assert.equal(key, revision({ ...saved, steps: saved.steps.map((s) => ({ ...s, x: 54, y: 321 })) }));
  const opts = { workflowId: saved.id, model: { endpointId: 'mock', model: 'model' } };
  assert.throws(() => launchWorkflow({ ...opts, unattended: true }), /trust/);
  const first = launchWorkflow(opts);
  assert.equal(await first.done, 'Review required');
  const changed = saveWorkflow({ ...saved, steps: saved.steps.map((s) => (s.id === 'push' ? { ...s, text: 'Different' } : s)) });
  assert.notEqual(key, revision(changed));
  assert.throws(() => reviewRun(first.runId, key, true), /changed/);
  const second = launchWorkflow(opts);
  reviewRun(second.runId, revision(changed), false);
  assert.equal(useFlowHistory.getState().trusted[revision(changed)], true);
  assert.equal(useFlowHistory.getState().runs[second.runId].trustOnly, true);
  assert.equal(useFlowHistory.getState().runs[second.runId].logs.length, 0);
});

test('agent-authored workflows and slash commands share review and link the right chat', async () => {
  const client = makeDevice('Workflow chat');
  const { useChats } = client.use('@/store/chats');
  const { useFlowHistory } = client.use('@/store/workflows');
  const { WORKFLOW_TOOLS } = client.use('@/lib/tools/workflows');
  const { submitMessage } = client.use('@/lib/chat');
  const conversationId = useChats.getState().create('test', 'test');
  const messageId = useChats.getState().addMessage(conversationId, { role: 'assistant', content: [], status: 'done' });
  const call = async (method, args) =>
    JSON.parse((await WORKFLOW_TOOLS.find((t) => t.name === `workflow_${method}`).run(args, { conversationId, messageId })).output);
  const saved = await call('create', { definition: JSON.stringify(w) });
  assert.equal((await call('inspect', { id: saved.id })).slug, w.slug);
  const run = await call('run', { id: saved.id });
  assert.equal(run.status, 'review');
  assert.equal((await call('status', { runId: run.runId })).status, 'review');
  const messages = () => useChats.getState().conversations[conversationId].messages;
  assert.match(messages()[0].workflowLinks[run.runId], /Review/);
  assert.equal(submitMessage(conversationId, '/update-and-push beta34, dev', []), conversationId);
  const card = messages().at(-1);
  assert.notEqual(card.workflowRunId, run.runId);
  const review = useFlowHistory.getState().runs[card.workflowRunId];
  assert.equal(review.inputs.version, 'beta34');
  assert.equal(review.inputs.branch, 'dev');
  assert.equal(review.status, 'review');
});

for (const args of ['beta34, dev', 'branch=dev', ''])
  test(`release graph with mock agents and isolated local remote: ${args || 'defaults'}`, async (t) => {
    const { runGraph, validateGraph } = d.use('@/lib/workflows/graph');
    validateGraph(w);
    const cwd = mkdtempSync(join(tmpdir(), 'flow-test-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const git = (...argv) =>
      execFileSync(
        'git',
        [
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=test@example.invalid',
          '-c',
          'commit.gpgSign=false',
          '-c',
          'core.hooksPath=NUL',
          ...argv,
        ],
        { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      ).trim();
    git('init', '-b', 'main');
    git('init', '--bare', 'remote.git');
    const inputs = parseArgs(w, args),
      order = [];
    await runGraph(w, inputs, {
      parallel: 3,
      signal: new AbortController().signal,
      log: () => {},
      execute: async (step) => {
        order.push(step.id);
        if (step.id === 'bump') {
          assert.match(step.text, /to beta34 in this project/);
          writeFileSync(join(cwd, 'version'), inputs.version);
        }
        if (step.id === 'changes') writeFileSync(join(cwd, 'CHANGELOG.md'), 'Updated');
        if (step.id === 'push') {
          assert.match(step.text, /changes completed/);
          git('add', 'CHANGELOG.md', ...(inputs.version ? ['version'] : []));
          git('commit', '-m', 'fixture');
          const branch = inputs.branch || git('branch', '--show-current');
          git('push', './remote.git', `HEAD:refs/heads/${branch}`);
          assert.equal(git('--git-dir=remote.git', 'rev-parse', `refs/heads/${branch}`), git('rev-parse', 'HEAD'));
        }
        return { output: step.id + ' completed' };
      },
    });
    assert.deepEqual(order, inputs.version ? ['bump', 'changes', 'push'] : ['changes', 'push']);
  });
