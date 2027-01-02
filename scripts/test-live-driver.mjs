import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as flush } from 'node:timers/promises';
import ts from 'typescript';

function load(file, mocks = {}) {
  const source = readFileSync(new URL(`../src/lib/live/${file}.ts`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const exports = {};
  new Function('exports', 'require', outputText)(exports, key => mocks[key] ?? assert.fail(key));
  return exports;
}
const models = load('models', { '@/platform/desktop': { isDesktop: () => true } });
const mic = load('microphone');
function fixture({ computer = false, pending = false, muted = false } = {}) {
  const events = [];
  const controller = new AbortController();
  const endpoint = { id: 'a', type: 'openai', baseUrl: 'http://localhost:8099/v1' };
  const settings = { computer: { mode: computer ? 'ask' : 'off', live: { endpointId: 'a', provider: 'vllm', model: 'test', speak: false } }, endpoints: [endpoint], disabledTools: [] };
  const host = {
    phase: 'idle',
    async begin() { events.push('armed'); this.phase = 'running'; this.sessionId = 'session'; },
    async end() { events.push('disarmed'); },
    async observe() {}, note() {},
  };
  let config;
  class Adapter {
    constructor(cfg) { config = cfg; }
    async connect() { events.push('connecting'); if (pending) await new Promise(() => {}); }
    appendFrame() { events.push('frame'); }
    appendAudio(samples) { events.push([...samples]); }
    sendToolResult(id, name, output) { events.push(`${id}:${output}`); }
    close() { events.push('closed'); }
  }
  const recorder = {
    async permission() { return true; },
    async start(opts) { assert.equal(opts.call, true); events.push('mic'); },
    async poll(since) { return { pcm: 'chunk', total: since + 2, recording: true, level: 0 }; },
    async cancel() { events.push('cancel'); },
  };
  const { startLiveSession } = load('driver', {
    '@/lib/computer/host': { hostComputerFrame: async () => ({ jpeg: 'frame' }) },
    '@/lib/computer/orb': { orbMuted: () => false, orbSignal() {} },
    '@/lib/speech': { getRecorder: () => recorder, pcmFromBase64: () => Int16Array.of(3, 4) },
    '@/lib/storage': { apiKeys: { get: async () => null } },
    '@/store/computer': { useComputerSession: { getState: () => host } },
    '@/store/settings': { useSettings: { getState: () => settings } },
    './gemini': {}, './openai': {}, './minicpm': {}, './models': models, './vllm': { VllmDuplexAdapter: Adapter },
    './player': { createPlayer: () => ({ play() { events.push('play'); }, interrupt() { events.push('interrupt'); }, close() {}, playing: false }) },
    './chatTools': { voiceTools: (_, signal) => {
      signal.addEventListener('abort', () => events.push('cancelTools'));
      return { tools: [{ name: 'web_search' }], run: async () => 'answer' };
    } },
    './tools': { LIVE_TOOLS: [{ name: 'click' }], runLiveTool: async () => ({ output: 'clicked' }) },
  });
  const voice = computer ? undefined : { muted: () => muted, update() {} };
  return { start: () => mic.withCallMic(() => startLiveSession({ conversationId: 'chat', signal: controller.signal, voice })),
    stop: () => controller.abort(), events, settings, get cfg() { return config; } };
}

test('voice alone: duplex playback, tool round trip, no computer authority, hang-up', async t => {
  const f = fixture();
  t.after(f.stop);
  const call = await f.start();
  await assert.rejects(f.start(), /End the current/);
  assert.equal(f.cfg.video, false);
  const cb = f.cfg.callbacks;
  cb.onAudioDelta(Int16Array.of(1), 24000);
  cb.onSpeechStarted();
  for (const id of ['1', '1', '2']) cb.onToolCall({ id, name: id === '1' ? 'web_search' : 'click', args: {} });
  await flush();
  f.stop();
  await call.ended;
  assert.deepEqual(f.events, ['connecting', 'mic', [3, 4], 'play', 'interrupt', '1:answer', '2:Not done: Tool not available.', 'cancelTools', 'closed', 'cancel']);
  assert.equal(mic.callInProgress(), false);
});
test('muted input preserves time but sends no speech', async t => {
  const f = fixture({ muted: true });
  t.after(f.stop);
  const call = await f.start();
  f.stop(); await call.ended;
  assert.deepEqual(f.events[2], [0, 0]);
});
test('computer call sends screen frames and rechecks disabled tools', async t => {
  const f = fixture({ computer: true });
  t.after(f.stop);
  const call = await f.start();
  assert.equal(f.cfg.video, true);
  f.cfg.callbacks.onToolCall({ id: '1', name: 'click', args: {} });
  await flush();
  f.settings.disabledTools.push('computer_click');
  f.cfg.callbacks.onToolCall({ id: '2', name: 'click', args: {} });
  await flush();
  f.stop(); await call.ended;
  for (const entry of ['armed', 'frame', '1:clicked', '2:Not done: Tool not available.', 'disarmed']) assert.ok(f.events.includes(entry), entry);
});
test('can hang up before the server responds', async () => {
  const f = fixture({ pending: true });
  const connecting = f.start();
  await flush(); f.stop();
  await (await connecting).ended;
  assert.deepEqual(f.events, ['connecting', 'cancelTools', 'closed']);
  assert.equal(mic.callInProgress(), false);
});
test('hosted and self-hosted endpoints are distinct', () => {
  for (const [host, expected] of [['api.modelbest.ai', 'minicpm'], ['api.openai.com', 'openai'], ['api.openai.com.example.org', 'vllm']]) {
    assert.equal(models.realtimeProvider({ baseUrl: `https://${host}/v1`, type: 'openai' }), expected);
  }
});
