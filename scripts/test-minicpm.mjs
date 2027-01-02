// The MiniCPM-o 5.5 duplex adapter against a fake WebSocket: node --test scripts/test-minicpm.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const ts = createRequire(path.join(root, 'package.json'))('typescript');

/** Loads a TypeScript module from src/lib with its imports answered from `stubs`. */
function load(file, stubs = {}) {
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

const { MiniCPMAdapter } = load('live/minicpm.ts', { './pcm': load('live/pcm.ts', { '../speech/wav': load('speech/wav.ts') }) });

let socket;
class FakeSocket {
  constructor(url, protocols) {
    this.url = url;
    this.protocols = protocols;
    this.readyState = 0;
    this.sent = [];
    socket = this;
  }
  send(data) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen();
  }
  receive(event) {
    this.onmessage({ data: JSON.stringify(event) });
  }
  units() {
    return this.sent.filter((m) => m.type === 'input.append').map((m) => m.input);
  }
}
globalThis.WebSocket = FakeSocket;

const tool = { name: 'click', description: 'Click', parameters: { type: 'object', properties: {} } };

function make(extra = {}) {
  const log = { audio: [], text: [], calls: [], closed: [], errors: [] };
  const adapter = new MiniCPMAdapter({
    apiKey: 'sk-test',
    model: 'MiniCPM-o-5.5',
    instructions: 'Be brief.',
    speak: true,
    tools: [tool],
    callbacks: {
      onStatus: () => {},
      onTranscript: (role, text) => log.text.push([role, text]),
      onToolCall: (call) => log.calls.push(call),
      onAudioDelta: (pcm, rate) => log.audio.push([Array.from(pcm), rate]),
      onClosed: (reason) => log.closed.push(reason),
      onError: (message) => log.errors.push(message),
    },
    ...extra,
  });
  return { adapter, log };
}

async function connected(extra) {
  const made = make(extra);
  const done = made.adapter.connect();
  socket.open();
  socket.receive({ type: 'session.created', session_id: 's' });
  await done;
  return { ...made, ws: socket };
}

const floats = (b64) => {
  const bytes = Buffer.from(b64, 'base64');
  return Array.from({ length: bytes.length / 4 }, (_, i) => bytes.readFloatLE(i * 4));
};
const float32 = (values) => {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => bytes.writeFloatLE(v, i * 4));
  return bytes.toString('base64');
};
const mic = (seconds, value = 16384) => new Int16Array(Math.round(16000 * seconds)).fill(value);
const clock = (t) => t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });

test('hosted audio session: URL, subprotocol auth, session.init, ready only on session.created', async (t) => {
  clock(t);
  const { adapter } = make();
  let ready = false;
  const done = adapter.connect().then(() => (ready = true));
  assert.equal(socket.url, 'wss://api.modelbest.ai/v1/realtime?model=MiniCPM-o-5.5&mode=audio');
  assert.deepEqual(socket.protocols, ['map.realtime', 'map-api-key.sk-test']);
  socket.open();
  assert.deepEqual(socket.sent, [
    {
      type: 'session.init',
      payload: {
        fc_duplex: true,
        system: { segments: [{ kind: 'text', text: 'Be brief.' }], tools: [{ type: 'function', function: tool }] },
        generate_audio: true,
      },
    },
  ]);
  socket.receive({ type: 'session.queue_done' });
  await Promise.resolve();
  assert.equal(ready, false);
  socket.receive({ type: 'session.created' });
  await done;
  adapter.close();
  assert.deepEqual(socket.sent.at(-1), { type: 'session.close' });
  assert.equal(socket.readyState, 3);
});

test('custom base URLs, and a keyless local server gets no subprotocol', async (t) => {
  clock(t);
  for (const [baseUrl, expected] of [
    ['http://localhost:8000', 'ws://localhost:8000/v1/realtime'],
    ['http://localhost:8000/v1/', 'ws://localhost:8000/v1/realtime'],
    ['localhost:8000/v1/realtime', 'ws://localhost:8000/v1/realtime'],
    ['https://gateway.example.com/minicpm/v1', 'wss://gateway.example.com/minicpm/v1/realtime'],
    ['ws://192.168.1.5:9000/realtime', 'ws://192.168.1.5:9000/realtime'],
  ]) {
    const { adapter } = make({ apiKey: '', baseUrl });
    const done = adapter.connect();
    assert.equal(socket.url, `${expected}?model=MiniCPM-o-5.5&mode=audio`);
    assert.equal(socket.protocols, undefined);
    adapter.close();
    await assert.rejects(done, /closed/);
  }
});

test('bad setups fail without leaking the key', async (t) => {
  clock(t);
  await assert.rejects(make({ apiKey: '' }).adapter.connect(), /API key/);
  await assert.rejects(make({ apiKey: 'Bearer sk-secret' }).adapter.connect(), (e) => !e.message.includes('sk-secret'));
  await assert.rejects(make({ baseUrl: 'ftp://x' }).adapter.connect(), /not a valid/);

  const refused = make().adapter.connect();
  socket.open();
  socket.receive({ type: 'error', error: { code: 'session_failed', message: 'bad key sk-test' } });
  await assert.rejects(refused, (e) => /session_failed/.test(e.message) && !e.message.includes('sk-test'));

  const silent = make().adapter.connect();
  socket.open();
  t.mock.timers.tick(60_000);
  await assert.rejects(silent, /did not confirm/);
  assert.equal(socket.readyState, 3);
});

test('audio goes out as exact one-second float32 units', async (t) => {
  clock(t);
  const { adapter, ws } = await connected();
  for (let i = 0; i < 9; i++) adapter.appendAudio(mic(0.12), 16000);
  assert.equal(ws.units().length, 1);
  const [unit] = ws.units();
  assert.deepEqual(Object.keys(unit), ['input_id', 'audio_base64']);
  assert.equal(unit.input_id, 'unit_000000');
  assert.equal(Buffer.from(unit.audio_base64, 'base64').length, 64000);
  assert.ok(floats(unit.audio_base64).every((v) => v === 0.5));
  // 48 kHz input is resampled.
  adapter.appendAudio(new Int16Array(48000).fill(-16384), 48000);
  assert.equal(ws.units().length, 2);
  assert.equal(floats(ws.units()[1].audio_base64).at(-1), -0.5);
  adapter.close();
});

test('a quiet or muted microphone still sends one unit a second', async (t) => {
  clock(t);
  const { adapter, ws } = await connected();
  adapter.appendAudio(mic(0.25), 16000);
  t.mock.timers.tick(900);
  assert.equal(ws.units().length, 0);
  t.mock.timers.tick(100);
  assert.equal(ws.units().length, 1);
  const first = floats(ws.units()[0].audio_base64);
  assert.equal(first[3999], 0.5);
  assert.equal(first[4000], 0);
  for (let i = 0; i < 30; i++) t.mock.timers.tick(100);
  assert.equal(ws.units().length, 4);
  assert.ok(floats(ws.units()[3].audio_base64).every((v) => v === 0));
  adapter.close();
  t.mock.timers.tick(5000);
  assert.equal(ws.units().length, 4);
});

test('a flowing microphone is not padded with silence', async (t) => {
  clock(t);
  const { adapter, ws } = await connected();
  for (let i = 0; i < 100; i++) {
    t.mock.timers.tick(100);
    adapter.appendAudio(mic(0.1, 100), 16000);
  }
  assert.equal(ws.units().length, 10);
  assert.ok(ws.units().every((u) => floats(u.audio_base64).every((v) => v !== 0)));
  adapter.close();
});

test('omni: exactly one frame per unit, none sent before the first frame', async (t) => {
  clock(t);
  const { adapter, ws } = await connected({ video: true });
  assert.match(ws.url, /mode=omni$/);
  assert.equal(ws.sent[0].payload.max_slice_nums, 4);
  adapter.appendAudio(mic(5), 16000);
  t.mock.timers.tick(3000);
  assert.equal(ws.units().length, 0);
  adapter.appendFrame('data:image/jpeg;base64,AAAA');
  adapter.appendAudio(mic(0.1), 16000);
  assert.equal(ws.units().length, 2); // Only the latest 2 s were held.
  assert.ok(ws.units().every((u) => u.video_frames.length === 1 && u.video_frames[0] === 'AAAA'));
  adapter.appendFrame('BBBB');
  t.mock.timers.tick(1500);
  assert.deepEqual(ws.units().at(-1).video_frames, ['BBBB']);
  adapter.close();
});

test('tool calls run once and get exactly one result', async (t) => {
  clock(t);
  const { adapter, ws, log } = await connected({ video: true });
  const done = (id, call, extra) => ws.receive({ type: 'response.tool_call.done', tool_call_id: id, call, ...extra });
  const results = () => ws.sent.filter((m) => m.type === 'input.tool_result');
  ws.receive({ type: 'response.tool_call.begin', tool_call_id: 'tc_1' });
  done('tc_1', { name: 'click', arguments: '{"element":3}' });
  done('tc_1', { name: 'click', arguments: '{"element":3}' });
  done('tc_2', { name: 'click', arguments: { x: 1 } });
  assert.deepEqual(log.calls, [
    { id: 'tc_1', name: 'click', args: { element: 3 } },
    { id: 'tc_2', name: 'click', args: { x: 1 } },
  ]);
  adapter.sendToolResult('tc_1', 'click', 'Clicked.', 'CCCC');
  adapter.sendToolResult('tc_1', 'click', 'Again.');
  adapter.sendToolResult('tc_unknown', 'click', 'Nope.');
  assert.deepEqual(results(), [{ type: 'input.tool_result', tool_call_id: 'tc_1', content: 'Clicked.' }]);
  t.mock.timers.tick(1000);
  assert.deepEqual(ws.units().at(-1).video_frames, ['CCCC']);

  // A parse failure is answered by the server; bad names and arguments are answered here.
  done('tc_3', { name: 'click' }, { error: { message: 'parse failed' } });
  adapter.sendToolResult('tc_3', 'click', 'x');
  done('tc_4', { name: 'rm', arguments: '{}' });
  done('tc_5', { name: 'click', arguments: '{oops' });
  assert.equal(log.calls.length, 2);
  assert.deepEqual(results().map((r) => r.tool_call_id), ['tc_1', 'tc_4', 'tc_5']);
  adapter.close();
});

test('replies: text steps, float32 audio, thinking ignored, full_text not repeated', async (t) => {
  clock(t);
  const { adapter, ws, log } = await connected();
  ws.receive({ type: 'response.think.delta', steps: [{ kind: 'text', text: 'hidden' }] });
  ws.receive({ type: 'response.spoken.delta', steps: [{ kind: 'pending' }, { kind: 'text', text: 'Hi ' }], audio: float32([0, 0.5, -1, 1.5]) });
  ws.receive({ type: 'response.spoken.end', reason: 'slot_end' });
  ws.receive({ type: 'response.spoken.delta', steps: [{ kind: 'text', text: 'there.' }] });
  ws.receive({ type: 'response.spoken.end', reason: 'turn_eos', full_text: 'Hi there.' });
  ws.receive({ type: 'response.spoken.end', reason: 'turn_eos', full_text: 'Only at the end.' });
  assert.deepEqual(log.text, [
    ['assistant', 'Hi '],
    ['assistant', 'there.'],
    ['assistant', 'Only at the end.'],
  ]);
  assert.deepEqual(log.audio, [[[0, 16384, -32768, 32767], 24000]]);
  adapter.close();
});

test('the server ending a session reports it once and stops sending', async (t) => {
  clock(t);
  for (const event of [
    { type: 'session.closed', reason: 'timeout' },
    { type: 'error', error: { code: 'backend_error', message: 'boom' } },
  ]) {
    const { ws, log } = await connected();
    ws.receive(event);
    ws.onclose({ reason: '' });
    t.mock.timers.tick(3000);
    assert.equal(log.closed.length, 1);
    assert.match(log.closed[0], /timeout|backend_error/);
    assert.equal(log.errors.length, event.type === 'error' ? 1 : 0);
    assert.equal(ws.units().length, 0);
  }
});
