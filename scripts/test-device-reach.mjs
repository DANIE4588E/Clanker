// Finding paired devices and keeping hold of them (src/lib/devices: reach, client), on networks where
// addresses come and go, as with a phone on mobile data and a VPN.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDevice, pair, until, wait } from './devices.mjs';

const store = (d, name) => d.use(`@/store/${name}`)[`use${name[0].toUpperCase()}${name.slice(1)}`].getState();
const idOf = (d) => d.use('@/store/devices').selfDeviceId();
const record = (d) => store(d, 'devices').devices[0];
const online = (d, other) => d.use('@/lib/devices/reach').isOnline(idOf(other));
const check = (d) => d.use('@/lib/devices/reach').check(record(d));
const sync = (from, to) => from.use('@/lib/devices/sync').syncWith(idOf(to));
const say = (d) => {
  const id = store(d, 'chats').create('ep', 'm');
  store(d, 'chats').addMessage(id, { role: 'user', content: [{ type: 'text', text: 'hi' }], status: 'done' });
  return id;
};
const hasChat = (d, id) => !!store(d, 'chats').conversations[id];

test('a phone that doesn’t know its address can still be called', async () => {
  const [phone, pc] = [makeDevice('Phone'), makeDevice('PC')];
  phone.urls = [];
  await pair(pc, phone);
  assert.deepEqual(record(pc).urls, [phone.url]);
  const id = say(pc);
  await sync(pc, phone);
  assert.ok(hasChat(phone, id));
});

test('a pair saved without an address gets one at the next request', async () => {
  const [phone, pc] = [makeDevice('Phone'), makeDevice('PC')];
  phone.urls = [];
  await pair(pc, phone);
  // As saved by the version before.
  store(pc, 'devices').update(idOf(phone), { urls: [], port: undefined });
  await sync(phone, pc);
  await until(() => online(pc, phone) && record(pc).urls.length, 'the PC to find the phone');
  assert.deepEqual(record(pc).urls, [phone.url]);
  const id = say(pc);
  await sync(pc, phone);
  assert.ok(hasChat(phone, id));
});

test('a device that calls but can’t be called isn’t shown as reachable', async () => {
  const [phone, pc] = [makeDevice('Phone'), makeDevice('PC')];
  await pair(pc, phone);
  // A firewall: nothing gets to the phone.
  pc.tamper = () => Promise.reject(new TypeError('Network request failed'));
  await check(pc);
  const id = say(phone);
  await sync(phone, pc);
  await wait(100);
  assert.ok(hasChat(pc, id), 'the phone’s own syncs work');
  assert.equal(online(pc, phone), false);
  assert.equal(pc.use('@/lib/devices/sync').useSyncStatus.getState().devices[idOf(phone)].error, undefined);
});

test('an address it doesn’t have right now is kept', async () => {
  const [phone, pc] = [makeDevice('Phone'), makeDevice('PC')];
  const vpn = 'http://100.93.0.1:8791';
  phone.urls = [phone.url, vpn];
  await pair(pc, phone);
  phone.urls = [phone.url];
  await phone.use('@/lib/devices/client').RemoteDevice.prototype.app.call(
    new (phone.use('@/lib/devices/client').RemoteDevice)(record(phone)),
    'hello',
    await phone.use('@/lib/devices/host').contact()
  );
  assert.deepEqual(record(pc).urls, [phone.url, vpn]);
  // Nor does pairing again lose it.
  await pair(pc, phone);
  assert.deepEqual(record(pc).urls, [phone.url, vpn]);
});

test('only addresses that can be called back are learned', () => {
  const { callbackUrl } = makeDevice('A').use('@/lib/devices/host');
  assert.equal(callbackUrl('::ffff:100.93.0.1', { platform: 'android' }), 'http://100.93.0.1:8791');
  assert.equal(callbackUrl('100.93.0.1', { port: 9000, urls: ['http://1.2.3.4:8790'] }), 'http://100.93.0.1:9000');
  assert.equal(callbackUrl('100.93.0.1', { urls: ['http://1.2.3.4:8795'] }), 'http://100.93.0.1:8795');
  for (const address of ['127.0.0.1', '::1', 'fe80::1', '169.254.1.1', '', undefined]) assert.equal(callbackUrl(address, {}), null);
});

test('a connection that goes silent ends the sync, and the next one works', async () => {
  const [a, b] = [makeDevice('Phone'), makeDevice('PC')];
  await pair(a, b);
  const id = say(b);
  let silent = false;
  a.tamper = ({ path }, other) => {
    if (path.endsWith('sync.get')) silent = true;
    // Like a dead route: no answer, no error, and deaf to being cancelled.
    return silent && other === b ? new Promise(() => {}) : undefined;
  };
  // The probes give up on their own clock, which a fetch that ignores its signal would outlast.
  const before = Date.now();
  const first = sync(a, b).then(() => 'done', (e) => e.message);
  await until(() => silent, 'the sync to get going');
  a.tamper = ({ path }) => (path.endsWith('/v1/info') ? Promise.reject(new TypeError('Network request failed')) : undefined);
  assert.match(await first, /Lost the connection to PC/);
  assert.ok(Date.now() - before < 20_000);
  a.tamper = undefined;
  await sync(a, b);
  assert.ok(hasChat(a, id));
});

test('a slow answer is waited for while the device is there', async () => {
  const [a, b] = [makeDevice('Phone'), makeDevice('PC')];
  await pair(a, b);
  const id = say(b);
  a.tamper = async (request, other) => {
    if (request.path.endsWith('sync.get')) await wait(12_000);
    return other.receive(request);
  };
  await sync(a, b);
  assert.ok(hasChat(a, id));
});

test('devices that found each other once reach each other from any network', async () => {
  const [a, b] = [makeDevice('Phone'), makeDevice('PC')];
  await pair(a, b);
  for (const d of [a, b]) d.use('@/lib/devices/reach').watchDevices();
  await until(() => online(a, b) && online(b, a), 'them to find each other');
  // Turned on while they can talk, each learns what to find the other by.
  for (const d of [a, b]) store(d, 'devices').setAnywhere(true);
  await until(() => record(a).node && record(b).node, 'the keys');
  assert.deepEqual([record(a).node, record(b).node], [b.host.node, a.host.node]);
  // Then on different networks.
  a.reachable = b.reachable = false;
  for (const [from, to] of [[a, b], [b, a]]) {
    const id = say(from);
    await sync(from, to);
    assert.ok(hasChat(to, id));
    assert.ok(record(from).urls.every((u) => !u.includes('127.0.0.1')), 'that address is for this run only');
  }
  // Off again on one, and it can't be found.
  store(b, 'devices').setAnywhere(false);
  await until(() => !b.host.node, 'it to be off');
  await assert.rejects(() => sync(a, b), /Can't reach PC/);
});
