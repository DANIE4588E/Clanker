import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(path.join(root, 'package.json'));
const ts = require('typescript');

function load(file, stubs = {}) {
  const code = ts.transpileModule(readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports){${code}\n})`, { filename: file })(
    (name) => {
      if (name in stubs) return stubs[name];
      throw new Error(`unexpected import ${name} from ${file}`);
    },
    module,
    module.exports
  );
  return module.exports;
}

const pcm = load('src/lib/live/pcm.ts', { '../speech/wav': load('src/lib/speech/wav.ts') });
const types = load('src/lib/live/types.ts');
const { VllmDuplexAdapter } = load('src/lib/live/vllm.ts', { './pcm': pcm, './types': types });

let socket;
class FakeSocket {
  readyState = 1;
  sent = [];
  constructor(...args) {
    this.args = args;
    socket = this;
  }
  send(data) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
    this.onclose?.({ reason: '' });
  }
  receive(msg) {
    this.onmessage({ data: JSON.stringify(msg) });
  }
}
globalThis.WebSocket = FakeSocket;

const TOOL = { name: 'click', description: 'Click.', parameters: { type: 'object', properties: {} } };

function make(extra = {}) {
  const got = { audio: [], transcript: [], calls: [], closed: [], errors: [], interrupts: 0 };
  const adapter = new VllmDuplexAdapter({
    apiKey: '',
    model: 'MiniCPM-o-5_5',
    instructions: 'Be brief.',
    speak: true,
    tools: [TOOL],
    callbacks: {
      onStatus: () => {},
      onTranscript: (role, text) => got.transcript.push([role, text]),
      onToolCall: (call) => got.calls.push(call),
      onAudioDelta: (samples, rate) => got.audio.push([samples, rate]),
      onSpeechStarted: () => got.interrupts++,
      onClosed: (reason) => got.closed.push(reason),
      onError: (message) => got.errors.push(message),
    },
    ...extra,
  });
  return { adapter, got };
}

async function connected(extra) {
  const made = make(extra);
  const ready = made.adapter.connect();
  socket.onopen();
  socket.receive({ type: 'session.created', session: {} });
  await ready;
  return { ...made, socket };
}

const appends = (s) => s.sent.filter((e) => e.type === 'input_audio_buffer.append');
const samplesOf = (event) => pcm.pcm16FromBytes(pcm.base64ToBytes(event.audio));

test('builds the duplex URL and connects without a key', async () => {
  const cases = [
    [undefined, 'ws://127.0.0.1:8099/v1/realtime?duplex=1'],
    ['localhost:9000', 'ws://localhost:9000/v1/realtime?duplex=1'],
    ['http://box:8099/v1/', 'ws://box:8099/v1/realtime?duplex=1'],
    ['https://host/proxy/v1', 'wss://host/proxy/v1/realtime?duplex=1'],
    ['ws://host:1/v1/realtime?duplex=0&model=x&token=t', 'ws://host:1/v1/realtime?duplex=1&token=t'],
  ];
  for (const [baseUrl, expected] of cases) {
    const { adapter } = await connected({ baseUrl });
    assert.deepEqual(socket.args, [expected]);
    adapter.close();
  }
});

test('opens a session with the tools and closes it cleanly', async () => {
  const { adapter, got, socket: s } = await connected();
  const { type, session } = s.sent[0];
  assert.equal(type, 'session.update');
  assert.equal(session.model, 'MiniCPM-o-5_5');
  assert.equal(session.instructions, 'Be brief.');
  assert.deepEqual(session.tools, [{ type: 'function', ...TOOL }]);
  assert.equal(session.sample_rate_hz, 16000);
  assert.equal(session.audio.output.sample_rate_hz, 24000);
  assert.equal(session.playback_commit_policy, 'commit_all_on_done');
  assert.equal(session.modalities, undefined);
  adapter.close();
  assert.equal(s.sent.at(-1).type, 'session.close');
  assert.deepEqual(got.closed, []);
});

test('rejects a refused or dropped handshake', async () => {
  let { adapter } = make();
  let ready = adapter.connect();
  socket.onopen();
  socket.receive({ type: 'error', error: 'no room', code: 'resource_exhausted' });
  await assert.rejects(ready, /refused the session: no room/);

  ({ adapter } = make());
  ready = adapter.connect();
  socket.onerror();
  await assert.rejects(ready, /without --api-key/);
});

test('times out when the session is never created', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { adapter } = make();
  const ready = adapter.connect();
  t.mock.timers.tick(60_000);
  await assert.rejects(ready, /did not start a session/);
});

test('sends audio in one-second 16 kHz units, audio only by default', async () => {
  const { adapter, socket: s } = await connected();
  adapter.appendFrame('ignored');
  adapter.appendAudio(new Int16Array(12000).fill(5), 16000);
  assert.equal(appends(s).length, 0);
  adapter.appendAudio(new Int16Array(36000).fill(5), 24000); // 1.5 s at 24 kHz
  const units = appends(s);
  assert.equal(units.length, 2);
  for (const unit of units) {
    assert.equal(samplesOf(unit).length, 16000);
    assert.equal(unit.sample_rate_hz, 16000);
    assert.equal(unit.video_frames, undefined);
  }
  adapter.close();
});

test('attaches each screen frame to one unit when video is on', async () => {
  const { adapter, socket: s } = await connected({ video: true });
  adapter.appendFrame('old');
  adapter.appendFrame('new');
  adapter.appendAudio(new Int16Array(32000), 16000);
  assert.deepEqual(appends(s).map((u) => u.video_frames), [['new'], undefined]);
  adapter.close();
});

test('feeds silence while the microphone is muted', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const { adapter, socket: s } = await connected();
  adapter.appendAudio(new Int16Array(100).fill(7), 16000);
  t.mock.timers.tick(1000);
  assert.equal(appends(s).length, 0);
  t.mock.timers.tick(1000);
  const [unit] = appends(s);
  assert.deepEqual([...samplesOf(unit).subarray(98, 102)], [7, 7, 0, 0]);
  adapter.close();
  t.mock.timers.tick(5000);
  assert.equal(appends(s).length, 1);
});

test('runs a function call and returns its result with the fresh screenshot', async () => {
  const { adapter, got, socket: s } = await connected({ video: true });
  const item = { type: 'function_call', call_id: 'fc_call_000001', name: 'click' };
  s.receive({ type: 'response.output_item.added', item });
  const done = { type: 'response.function_call_arguments.done', call_id: item.call_id, arguments: '{"element":12}' };
  s.receive(done);
  s.receive(done);
  assert.deepEqual(got.calls, [{ id: item.call_id, name: 'click', args: { element: 12 } }]);

  adapter.appendFrame('before-click');
  const before = s.sent.length;
  adapter.sendToolResult(item.call_id, 'click', 'x'.repeat(7000), 'after-click');
  assert.equal(s.sent.length, before + 1); // no response.create
  const result = s.sent.at(-1);
  assert.equal(result.type, 'conversation.item.create');
  assert.equal(result.item.type, 'function_call_output');
  assert.equal(result.item.call_id, item.call_id);
  assert.ok(result.item.output.length < 6100);
  adapter.appendAudio(new Int16Array(16000), 16000);
  assert.deepEqual(appends(s)[0].video_frames, ['after-click']);
  adapter.close();
});

test('does not answer a call the server settled', async () => {
  const { adapter, socket: s } = await connected();
  s.receive({ type: 'response.output_item.added', item: { type: 'function_call', call_id: 'a', name: 'click' } });
  s.receive({ type: 'response.function_call_arguments.done', call_id: 'a', arguments: '{}' });
  s.receive({ type: 'duplex.function_call.settled', event: { call_id: 'a', state: 'cancelled' } });
  const before = s.sent.length;
  adapter.sendToolResult('a', 'click', 'done');
  assert.equal(s.sent.length, before);
  adapter.close();
});

test('passes on speech, transcripts, interruptions, errors and the session end', async () => {
  const { got, socket: s } = await connected();
  const delta = pcm.bytesToBase64(pcm.bytesFromPcm16(new Int16Array([1, -1, 300])));
  s.receive({ type: 'response.output_audio.delta', delta, sample_rate_hz: 24000 });
  s.receive({ type: 'response.output_audio_transcript.delta', delta: 'Hi' });
  s.receive({ type: 'response.output_audio_transcript.delta', delta: '' });
  s.receive({ type: 'response.output_text.delta', delta: ' there' });
  s.receive({ type: 'response.done', response: { status: 'completed' } });
  assert.equal(got.interrupts, 0);
  s.receive({ type: 'response.done', response: { status: 'cancelled' } });
  s.receive({ type: 'output_audio_buffer.cleared' });
  s.receive({ type: 'error', error: { code: 'bad_audio', message: 'Bad audio' } });
  s.receive({ type: 'session.expired', reason: 'idle_ttl_expired' });
  s.receive({ type: 'session.expired', reason: 'idle_ttl_expired' });

  assert.deepEqual([...got.audio[0][0]], [1, -1, 300]);
  assert.equal(got.audio[0][1], 24000);
  assert.deepEqual(got.transcript, [['assistant', 'Hi'], ['assistant', ' there']]);
  assert.equal(got.interrupts, 2);
  assert.deepEqual(got.errors, ['Bad audio']);
  assert.equal(got.closed.length, 1);
  assert.match(got.closed[0], /idle_ttl_expired/);
});
