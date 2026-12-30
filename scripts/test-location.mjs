import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { makeDevice, pair, until } from './devices.mjs';

const ts = createRequire(import.meta.url)('typescript');

// ---- The phone's own part, with expo-location stubbed ---------------------------------------------

const types = {};
function compile(file, requires, exports = {}) {
  const { outputText } = ts.transpileModule(readFileSync(new URL(`../src/lib/location/${file}`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  vm.runInThisContext(`(function(require,exports){${outputText}\n})`)((n) => requires[n], exports);
  return exports;
}
compile('types.ts', {}, types);

function phone({ native = true, state = 'active', permission = { granted: true, canAskAgain: true }, services = true, fix, last = null } = {}) {
  const log = { prompts: 0, options: [] };
  const at = Date.now();
  const position = { coords: { latitude: 1.3521, longitude: 103.8198, accuracy: 25, altitude: null }, timestamp: at };
  const mod = compile('position.native.ts', {
    expo: { requireOptionalNativeModule: () => (native ? {} : null) },
    'react-native': { AppState: { currentState: state }, Platform: { OS: 'android' } },
    './types': types,
    'expo-location': {
      Accuracy: { Balanced: 3, High: 4 },
      requestForegroundPermissionsAsync: async () => (log.prompts++, permission),
      hasServicesEnabledAsync: async () => services,
      getCurrentPositionAsync: async (o) => (log.options.push(o), fix ? fix() : position),
      getLastKnownPositionAsync: async () => last && { ...position, timestamp: at - last },
      reverseGeocodeAsync: async () => [{ formattedAddress: null, name: '1', street: 'Orchard Road', city: 'Singapore', region: 'Singapore', country: 'Singapore' }],
    },
  });
  return { ...mod, log };
}

test('a phone asks for permission once for calls made together, then says where it is', async () => {
  const p = phone();
  const [a] = await Promise.all([p.currentPosition(), p.currentPosition(true)]);
  assert.equal(p.log.prompts, 1);
  assert.deepEqual(p.log.options.map((o) => o.accuracy), [3, 4]);
  assert.equal(a.latitude, 1.3521);
  assert.equal(a.place, '1, Orchard Road, Singapore');
});

test('a refusal, location turned off and an app off screen each say what to do, without reading anything', async () => {
  for (const [options, says] of [
    [{ permission: { granted: false, canAskAgain: true } }, /asked again/],
    [{ permission: { granted: false, canAskAgain: false } }, /Permissions → Location/],
    [{ services: false }, /turned off on the phone/],
    [{ state: 'background' }, /isn’t on screen/],
    [{ native: false }, /Update Clanker/],
  ]) {
    const p = phone(options);
    await assert.rejects(p.currentPosition(), says);
    assert.equal(p.log.options.length, 0);
  }
  assert.equal(phone({ native: false }).positionSupported(), false);
  assert.equal(phone({ state: 'background' }).log.prompts, 0);
});

test('without a new position a recent one stands in, with its age', async () => {
  const fail = () => Promise.reject(new Error('no fix'));
  assert.ok((await phone({ fix: fail, last: 5 * 60_000 }).currentPosition()).ageMs >= 5 * 60_000);
  await assert.rejects(phone({ fix: fail }).currentPosition(), /no fix/);
});

// ---- Across paired devices ------------------------------------------------------------------------

// The devices of these tests take the web part, which asks the browser.
let reads = 0;
Object.defineProperty(globalThis.navigator, 'geolocation', {
  configurable: true,
  value: { getCurrentPosition: (ok) => (reads++, ok({ coords: { latitude: 1, longitude: 2, accuracy: 1500, altitude: null }, timestamp: Date.now() })) },
});

const ctx = (conversationId) => ({ conversationId, signal: new AbortController().signal });
const devicesOf = (d) => d.use('@/store/devices').useDevices.getState().devices;

async function paired(access) {
  const a = makeDevice('Computer');
  const b = makeDevice('Pixel');
  await pair(a, b, access);
  a.use('@/lib/devices/reach').watchDevices();
  b.use('@/lib/devices/reach').watchDevices();
  await until(() => a.use('@/lib/devices/reach').isOnline(devicesOf(a)[0].id) && devicesOf(a)[0].features?.includes('location'), 'the phone');
  return { a, b, tool: a.use('@/lib/tools/location').getLocation };
}

test('the location is that of the device the user wrote from, and else of this one', async () => {
  const { a, b, tool } = await paired('full');
  const { noteWriter } = a.use('@/lib/devices/location');
  const handle = devicesOf(a)[0].handle;

  const own = await tool.run({}, ctx('c1'));
  assert.match(own.output, /the device Clanker runs on here, measured just now/);
  assert.match(own.output, /about 1\.5 km/);
  assert.match(own.output, new RegExp(`pass device to locate it: ${handle}`));

  noteWriter('c1', devicesOf(a)[0].id);
  assert.match((await tool.run({}, ctx('c1'))).output, /^Location of Pixel/);
  assert.match((await tool.run({}, ctx('c2'))).output, /runs on here/);
  assert.match((await tool.run({ device: 'this' }, ctx('c1'))).output, /runs on here/);
  assert.match((await tool.run({ device: handle }, ctx('c2'))).output, /^Location of Pixel/);
  await assert.rejects(tool.run({ device: 'fridge' }, ctx('c1')), /No device "fridge"/);
  noteWriter('c1', null);
  assert.match((await tool.run({}, ctx('c1'))).output, /runs on here/);

  // Turned off on the phone, it stays there.
  b.use('@/store/settings').useSettings.getState().setToolsEnabled(['get_location'], false);
  const before = reads;
  await assert.rejects(tool.run({ device: handle }, ctx('c1')), /turned off for models/);
  assert.equal(reads, before);
});

test('a device that only syncs is not told', async () => {
  const { b } = await paired('full');
  const { locationHandlers } = b.use('@/lib/devices/location');
  const before = reads;
  await assert.rejects(locationHandlers['location.get']({}, { name: 'Computer', access: 'sync' }), /only syncs/);
  assert.equal(reads, before);
});

test('a message sent from another device sets whose location counts', () => {
  const source = readFileSync(new URL('../src/lib/devices/hosted.ts', import.meta.url), 'utf8');
  assert.match(source, /if \(name === 'submitMessage'\) noteWriter\(id, from\.id\)/);
});
