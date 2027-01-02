import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const nodeRequire = createRequire(path.join(root, 'package.json'));
const ts = nodeRequire('typescript');

test('Android dictation retains microphone permission after Expo plugins run', () => {
  // An image-picker opt-out can remove RECORD_AUDIO even when app.json explicitly lists it.
  const config = JSON.parse(execFileSync(process.execPath, [nodeRequire.resolve('expo/bin/cli'), 'config', '--type', 'introspect', '--json'], {
    cwd: root, encoding: 'utf8',
  }));
  const manifest = config._internal.modResults.android.manifest.manifest;
  const mic = manifest['uses-permission'].filter(({ $ }) => $['android:name'] === 'android.permission.RECORD_AUDIO');
  assert.equal(mic.length, 1);
  assert.notEqual(mic[0].$['tools:node'], 'remove');
});

test('whisper.rn gets dotprod and i8mm engines, picked best first, and patching twice changes nothing', () => {
  const plugin = nodeRequire('./plugins/withFastSpeech.js');
  const main = path.join(root, 'node_modules/whisper.rn/android/src/main');
  const cmake = plugin.patchCMake(readFileSync(path.join(main, 'CMakeLists.txt'), 'utf8'));
  const loader = plugin.patchLoader(readFileSync(path.join(main, 'java/com/rnwhisper/RNWhisper.java'), 'utf8'));
  assert.match(cmake, /"rnwhisper_v8_dotprod_i8mm" "arm" "-march=armv8\.2-a\+fp16\+dotprod\+i8mm"/);
  assert.match(cmake, /"rnwhisper_v8_dotprod" "arm" "-march=armv8\.2-a\+fp16\+dotprod"/);
  const order = ['rnwhisper_v8_dotprod_i8mm', 'rnwhisper_v8_dotprod', 'rnwhisper_v8fp16_va_2', 'rnwhisper_v8'].map((lib) => loader.indexOf(`tryLoadLibrary("${lib}")`));
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), `load order ${order}`);
  assert.equal(plugin.patchCMake(cmake), cmake);
  assert.equal(plugin.patchLoader(loader), loader);
  assert.throws(() => plugin.patchCMake('project(other)'), /withFastSpeech/);
});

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

const models = load('speech/models.ts');
const wav = load('speech/wav.ts');
const vad = load('speech/vad.ts');
const text = load('speech/text.ts');

// ---- models ------------------------------------------------------------------------------------

test('speech models: Parakeet is the default and covers English; Whisper covers everything', () => {
  assert.equal(models.DEFAULT_SPEECH_MODEL, 'parakeet-tdt-0.6b-v3');
  assert.equal(models.isSpeechModelId('parakeet-tdt-0.6b-v3'), true);
  assert.equal(models.isSpeechModelId('nope'), false);
  assert.equal(models.modelHandlesLanguage('parakeet-tdt-0.6b-v3', 'en'), true);
  assert.equal(models.modelHandlesLanguage('parakeet-tdt-0.6b-v3', 'zh'), false);
  assert.equal(models.modelForLanguage('parakeet-tdt-0.6b-v3', 'zh'), 'whisper-large-v3-turbo');
  assert.equal(models.modelForLanguage('parakeet-tdt-0.6b-v3', 'en'), 'parakeet-tdt-0.6b-v3');
  assert.equal(models.modelHandlesLanguage('whisper-large-v3-turbo', 'zh'), true);
  assert.equal(models.formatSpeechBytes(356 * 1024 * 1024), '356 MB');
});

test('speech models: Nemotron is desktop-only and covers European languages', () => {
  const id = 'nemotron-labs-unified-asr-0.6b';
  assert.equal(models.isSpeechModelId(id), true);
  assert.equal(models.modelOfferedOn(id, 'desktop'), true);
  assert.equal(models.modelOfferedOn(id, 'phone'), false);
  assert.equal(models.modelOfferedOn('parakeet-tdt-0.6b-v3', 'phone'), true);
  assert.equal(models.modelOfferedOn('whisper-large-v3-turbo', 'desktop'), false);
  assert.equal(models.modelHandlesLanguage(id, 'de'), true);
  assert.equal(models.modelHandlesLanguage(id, 'auto'), true);
  assert.equal(models.modelHandlesLanguage(id, 'ja'), false);
  assert.equal(models.modelForLanguage(id, 'fr'), id);
});

// ---- phone transcriber -------------------------------------------------------------------------

function phoneTranscriber({ failLoads = 0 } = {}) {
  const log = { loads: [], released: 0, pcm: [] };
  class File {
    exists = true;
    uri = 'file:///model.bin';
    delete() {}
  }
  const init = (kind) => async () => {
    log.loads.push(kind);
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (log.loads.length <= failLoads) throw new Error('no memory');
    return {
      transcribeData: (data) => {
        assert.ok(data instanceof ArrayBuffer);
        log.pcm.push(Array.from(new Int16Array(data)));
        return { stop: async () => {}, promise: Promise.resolve({ result: ' hello ' }) };
      },
      release: async () => void log.released++,
    };
  };
  const { getTranscriber } = load('speech/transcriber.native.ts', {
    'expo-file-system': { File, Directory: class {}, DownloadTask: class {}, Paths: {} },
    'react-native': { Platform: { OS: 'android' } },
    '../../../modules/clanker-speech': { ClankerSpeech: {} },
    './models': models,
    './wav': wav,
    'whisper.rn': { initParakeet: init('parakeet'), initWhisper: init('whisper') },
  });
  return { log, transcriber: getTranscriber() };
}

const PARAKEET = 'parakeet-tdt-0.6b-v3';

test('phone: a slice that arrives while the model preloads shares that load, and gets its exact samples', async () => {
  const { log, transcriber } = phoneTranscriber();
  const preload = transcriber.prepare(PARAKEET);
  const res = await transcriber.transcribe(new Int16Array([1, -2, 32767, -32768]), { model: PARAKEET });
  await preload;
  assert.deepEqual(log.loads, ['parakeet']);
  assert.deepEqual(log.pcm, [[1, -2, 32767, -32768]]);
  assert.equal(res.text, 'hello');
});

test('phone: a failed preload is retried by the next slice, and changing model releases the old one', async () => {
  const { log, transcriber } = phoneTranscriber({ failLoads: 1 });
  await assert.rejects(transcriber.prepare(PARAKEET), /no memory/);
  await transcriber.transcribe(new Int16Array(160), { model: PARAKEET });
  await transcriber.transcribe(new Int16Array(160), { model: 'whisper-large-v3-turbo' });
  assert.deepEqual(log.loads, ['parakeet', 'parakeet', 'whisper']);
  assert.equal(log.released, 1);
});

// ---- wav / base64 ------------------------------------------------------------------------------

test('wav: base64 round trips arbitrary bytes', () => {
  const bytes = new Uint8Array([0, 1, 2, 253, 254, 255, 10, 20, 30, 40]);
  assert.deepEqual(Array.from(wav.bytesFromBase64(wav.base64FromBytes(bytes))), Array.from(bytes));
  assert.equal(wav.base64FromBytes(new Uint8Array([72, 105])), 'SGk=');
});

test('wav: PCM16 to bytes and back, little endian', () => {
  const pcm = new Int16Array([0, 1, -1, 32767, -32768, 1234]);
  const bytes = wav.bytesFromPcm(pcm);
  assert.equal(bytes.length, 12);
  assert.equal(bytes[2], 1);
  assert.equal(bytes[4], 0xff);
  assert.equal(bytes[5], 0xff);
  assert.deepEqual(Array.from(wav.pcmFromBytes(bytes)), Array.from(pcm));
  assert.deepEqual(Array.from(wav.pcmFromBase64(wav.base64FromBytes(bytes))), Array.from(pcm));
});

test('wav: header is RIFF/WAVE, 16 kHz mono PCM16, with the right sizes', () => {
  const pcm = new Int16Array(1600); // 100 ms
  const bytes = wav.wavBytes(pcm, 16000);
  const view = new DataView(bytes.buffer);
  const tag = (at, n) => String.fromCharCode(...bytes.slice(at, at + n));
  assert.equal(bytes.length, 44 + 3200);
  assert.equal(tag(0, 4), 'RIFF');
  assert.equal(tag(8, 4), 'WAVE');
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint32(28, true), 32000);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(tag(36, 4), 'data');
  assert.equal(view.getUint32(40, true), 3200);
  assert.equal(view.getUint32(4, true), 36 + 3200);
});

// ---- VAD slicer --------------------------------------------------------------------------------

function tone(ms, amp = 6000, rate = 16000) {
  const n = Math.round((ms / 1000) * rate);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.round(amp * Math.sin((2 * Math.PI * 220 * i) / rate));
  return out;
}
const silenceBuf = (ms, rate = 16000) => new Int16Array(Math.round((ms / 1000) * rate));

function concat(...parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Int16Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

test('rmsLevel: silence is 0, a half-scale square wave is about 0.5', () => {
  assert.equal(vad.rmsLevel(new Int16Array(1000)), 0);
  const square = new Int16Array(1000).fill(16384);
  assert.ok(Math.abs(vad.rmsLevel(square) - 0.5) < 0.01);
});

test('Slicer: cuts on a pause after speech and keeps the tail', () => {
  const s = new vad.Slicer({ minSliceMs: 1000, silenceMs: 500, maxSliceMs: 20000, padMs: 100 });
  // 2 s speech, then 1 s silence, arriving in 100 ms chunks.
  const audio = concat(tone(2000), silenceBuf(1000));
  const slices = [];
  for (let i = 0; i < audio.length; i += 1600) slices.push(...s.push(audio.subarray(i, i + 1600)));
  assert.equal(slices.length, 1);
  assert.equal(slices[0].start, 0);
  assert.ok(slices[0].last === false);
  // Ends at the last voiced frame plus padding, not across the whole silence.
  assert.ok(slices[0].pcm.length >= 2000 * 16 && slices[0].pcm.length <= 2300 * 16, `len ${slices[0].pcm.length}`);
  assert.equal(s.slicesEmitted, 1);
});

test('Slicer: does not cut before the minimum, and cuts at the maximum for a monologue', () => {
  const s = new vad.Slicer({ minSliceMs: 3000, silenceMs: 400, maxSliceMs: 5000, padMs: 50 });
  const chunks = [];
  for (let i = 0; i < 60; i++) chunks.push(...s.push(tone(100))); // 6 s continuous speech
  assert.equal(chunks.length, 1);
  assert.ok(chunks[0].pcm.length <= 5000 * 16 + 1600);
  assert.ok(chunks[0].pcm.length >= 3000 * 16);
});

test('Slicer: flush returns the tail and null when there is only silence', () => {
  const s = new vad.Slicer({ silenceMs: 600 });
  s.push(tone(500));
  const last = s.flush();
  assert.ok(last && last.last === true && last.pcm.length === 8000);

  const quiet = new vad.Slicer({});
  quiet.push(silenceBuf(2000));
  assert.equal(quiet.flush(), null);

  const tiny = new vad.Slicer({});
  tiny.push(tone(50));
  assert.equal(tiny.flush(), null);
});

test('Slicer: slice offsets are absolute across cuts', () => {
  const s = new vad.Slicer({ minSliceMs: 1000, silenceMs: 300, padMs: 50 });
  const slices = [];
  slices.push(...s.push(concat(tone(1500), silenceBuf(600), tone(1500), silenceBuf(600))));
  const last = s.flush();
  if (last) slices.push(last);
  assert.ok(slices.length >= 2);
  assert.equal(slices[0].start, 0);
  assert.ok(slices[1].start >= 1500 * 16);
});

// ---- text placement ----------------------------------------------------------------------------

test('needsSpace: spaces between words, not before punctuation or inside brackets', () => {
  assert.equal(text.needsSpace('hello', 'world'), true);
  assert.equal(text.needsSpace('hello ', 'world'), false);
  assert.equal(text.needsSpace('(', 'world'), false);
  assert.equal(text.needsSpace('hello', ', yes'), false);
  assert.equal(text.needsSpace('', 'world'), false);
});

test('joinTranscript and applyDictation insert at the anchor with right spacing', () => {
  assert.equal(text.joinTranscript(['hello', 'world']), 'hello world');
  assert.equal(text.joinTranscript(['hello', '']), 'hello');
  assert.equal(text.applyDictation('', 0, 'hello world'), 'hello world');
  assert.equal(text.applyDictation('Before after', 7, 'inserted'), 'Before insertedafter'.replace('insertedafter', 'inserted after'));
  assert.equal(text.applyDictation('Beforeafter', 6, 'inserted'), 'Before inserted after');
  assert.equal(text.applyDictation('Fix this.', 4, 'that'), 'Fix that this.'.replace('that this', 'that this'));
  assert.equal(text.applyDictation('hello', 5, '', 'wor'), 'hello wor');
  assert.equal(text.applyDictation('typed', 5, '', ''), 'typed');
});

test('anchorFor removes a selected range and anchors at its start', () => {
  assert.deepEqual(text.anchorFor('hello world', { start: 6, end: 11 }), { base: 'hello ', anchor: 6 });
  assert.deepEqual(text.anchorFor('hello', { start: 5, end: 5 }), { base: 'hello', anchor: 5 });
  assert.deepEqual(text.anchorFor('hello', null), { base: 'hello', anchor: 5 });
});

test('cleanTranscript strips control tokens and tidies spacing', () => {
  assert.equal(text.cleanTranscript('  hello   world  \n\n\n\nnext \n line '), 'hello world\n\nnext\nline');
  assert.equal(text.cleanTranscript('<think>x</think>answer <|endoftext|>'), 'answer');
});

test('technicalTerms finds identifiers, camelCase, acronyms and mid-sentence names', () => {
  const terms = text.technicalTerms('I was editing Parakeet in whisper.rn with the TypeScript compiler and expo-audio on GPT6 today');
  for (const want of ['whisper.rn', 'expo-audio', 'Parakeet', 'TypeScript']) assert.ok(terms.includes(want), `missing ${want} in ${terms}`);
  assert.ok(!terms.includes('I'));
  assert.ok(terms.length <= 40);
});

test('formatSpeechPrompt keeps whole terms within its budget', () => {
  const prompt = text.formatSpeechPrompt(['alpha', 'beta', 'gamma'], 70);
  assert.ok(prompt.startsWith('Technical terms and names likely to be spoken:'));
  assert.ok(prompt.length <= 70);
  assert.equal(text.formatSpeechPrompt([], 600), '');
  assert.equal(text.formatSpeechPrompt(['  '], 600), '');
});

// ---- context builder ---------------------------------------------------------------------------

test('collectSpeechTerms pulls vocabulary, project, skills, memories, recent user text and draft', () => {
  const state = {
    voice: { vocabulary: ['Clanker', 'kubectl'], bias: true },
    conversations: {
      c1: {
        id: 'c1',
        title: 't',
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'Use whisper.rn to wire up expo-audio' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'ignored Snake_case_Assistant' }] },
          { role: 'user', content: [{ type: 'text', text: 'Now check the ParakeetModel class' }] },
        ],
      },
    },
  };
  const ctx = load('speech/context.ts', {
    '@/lib/projects': { projectOf: () => ({ name: 'Clanker' }) },
    '@/lib/skills': { skillsFor: () => [{ name: 'poteto-mode', description: '' }] },
    '@/lib/memory': { currentMemories: () => [{ id: 'm1', text: 'Prefers reviewing plans in ReviewScreen before changes' }] },
    '@/store/chats': {
      useChats: { getState: () => state },
      messageText: (m) => (m.content ?? []).filter((p) => p.type === 'text').map((p) => p.text).join('\n'),
    },
    '@/store/settings': { useSettings: { getState: () => ({ voice: { vocabulary: ['Clanker', 'kubectl'], bias: true } }) } },
    './text': text,
  });
  const terms = ctx.collectSpeechTerms({ conversationId: 'c1', draft: 'and then fix the parseArgs function' });
  for (const want of ['Clanker', 'kubectl', 'poteto-mode', 'whisper.rn', 'expo-audio', 'ParakeetModel', 'parseArgs']) {
    assert.ok(terms.some((t) => t.toLowerCase() === want.toLowerCase()), `missing ${want} in ${terms.join(', ')}`);
  }
  assert.ok(!terms.some((t) => /Snake_case_Assistant/i.test(t)), 'assistant text should not be used');
  const prompt = ctx.buildSpeechPrompt({ conversationId: 'c1', draft: 'parseArgs' });
  assert.ok(prompt.includes('parseArgs'));
  // bias off: no prompt
  const off = load('speech/context.ts', {
    '@/lib/projects': { projectOf: () => undefined },
    '@/lib/skills': { skillsFor: () => [] },
    '@/lib/memory': { currentMemories: () => [] },
    '@/store/chats': { useChats: { getState: () => ({ conversations: {} }) }, messageText: () => '' },
    '@/store/settings': { useSettings: { getState: () => ({ voice: { vocabulary: ['x'], bias: false } }) } },
    './text': text,
  });
  assert.equal(off.buildSpeechPrompt({ draft: 'whatever' }), '');
});

// ---- polish helpers ----------------------------------------------------------------------------

test('cleanPolished keeps output that is close to the raw length and rejects a summary', () => {
  const polish = load('speech/polish.ts', {
    '@/lib/providers': { getAdapter: () => {} },
    '@/lib/storage': { apiKeys: {} },
    '@/store/chats': { useChats: { getState: () => ({ conversations: {} }) }, messageText: () => '' },
    '@/store/settings': { resolveTaskModel: () => null, useSettings: { getState: () => ({ endpoints: [] }) } },
  });
  const raw = 'so i was thinking we should use parakeet in whisper rn and then ship it';
  assert.equal(polish.cleanPolished(raw, 'So I was thinking we should use Parakeet in whisper.rn and then ship it.'), 'So I was thinking we should use Parakeet in whisper.rn and then ship it.');
  assert.equal(polish.cleanPolished(raw, 'Use Parakeet.'), raw);
  assert.equal(polish.cleanPolished(raw, '<think>hmm</think>```\nSo I was thinking we should use Parakeet in whisper.rn and then ship it.\n```'), 'So I was thinking we should use Parakeet in whisper.rn and then ship it.');
  assert.equal(polish.polishPrompt('hello', ['Clanker']), 'Known terms: Clanker\n\nTranscript:\nhello');
  assert.equal(polish.polishPrompt('hello'), 'Transcript:\nhello');
});

// ---- voice calls -------------------------------------------------------------------------------

test('phone call: playback sends exact little-endian samples and does nothing once closed', () => {
  const log = [];
  const ClankerSpeech = {
    openPlayer: () => 7,
    play: (token, data, rate) => log.push(['play', token, Array.from(data), rate]),
    interrupt: (token) => log.push(['interrupt', token]),
    closePlayer: (token) => log.push(['close', token]),
    isPlaying: () => true,
  };
  const { createPlayer } = load('live/player.native.ts', {
    '../../../modules/clanker-speech': { ClankerSpeech },
    '../speech/wav': wav,
  });
  const player = createPlayer();
  player.play(new Int16Array([9, 1, -2]).subarray(1), 24000);
  assert.equal(player.playing, true);
  player.interrupt();
  player.close();
  player.close();
  player.play(new Int16Array([1]), 24000);
  player.interrupt();
  assert.equal(player.playing, false);
  assert.deepEqual(log, [['play', 7, [1, 0, 254, 255], 24000], ['interrupt', 7], ['close', 7]]);
});

test('phone call: the recorder asks for the call microphone without promising on-device audio', async () => {
  const log = [];
  const { getRecorder } = load('speech/recorder.native.ts', {
    'react-native': {
      Platform: { OS: 'android' },
      PermissionsAndroid: {
        PERMISSIONS: {},
        RESULTS: { GRANTED: 'granted' },
        request: async (_, rationale) => (log.push(rationale.message), 'granted'),
      },
    },
    '../../../modules/clanker-speech': {
      ClankerSpeech: { start: async () => log.push('start'), startCall: async () => log.push('startCall') },
    },
  });
  const recorder = getRecorder();
  await recorder.permission();
  await recorder.permission({ call: true });
  await recorder.start();
  await recorder.start({ call: true });
  assert.match(log[0], /stays on this phone/);
  assert.doesNotMatch(log[1], /stays on this phone/);
  assert.deepEqual(log.slice(2), ['start', 'startCall']);
});
