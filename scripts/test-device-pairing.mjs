// Pairing two devices, and what they say to each other afterwards (src/lib/devices: pairing, rpc, seal).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDevice, pair, until } from './devices.mjs';

const devicesOf = (d) => d.use('@/store/devices').useDevices.getState().devices;
const idOf = (d) => d.use('@/store/devices').selfDeviceId();
const HELLO = { name: 'Me', platform: 'android', os: 'android', urls: [] };
const client = (d) => new (d.use('@/lib/devices/client').RemoteDevice)(devicesOf(d)[0]);

test('both devices end up with the same pair, and either can call the other', async () => {
  const [a, b] = [makeDevice('Phone'), makeDevice('Tablet')];
  await pair(a, b);
  const [inA] = devicesOf(a);
  const [inB] = devicesOf(b);
  assert.equal(inA.id, idOf(b));
  assert.equal(inB.id, idOf(a));
  assert.equal(inA.token, inB.token);
  assert.equal(inA.token.length, 64);
  assert.deepEqual([inA.name, inA.access, inA.permission], ['Tablet', 'full', 'full']);
  assert.deepEqual([inB.name, inB.access, inB.permission], ['Phone', 'full', 'full']);
  for (const d of [a, b]) {
    const them = await client(d).app('hello', await d.use('@/lib/devices/host').contact());
    assert.equal(them.name, d === a ? 'Tablet' : 'Phone');
  }
});

test('neither the code nor the token travels, and what is said is unreadable', async () => {
  const [a, b] = [makeDevice('A'), makeDevice('B')];
  a.use('@/lib/devices/rpc').startDeviceRpc();
  b.use('@/lib/devices/rpc').startDeviceRpc();
  const { link } = await a.use('@/lib/devices/pairing').makePairCode('sync');
  const { parseDeviceLink, pairDevice } = b.use('@/lib/devices/pairing');
  await pairDevice(parseDeviceLink(link));
  await client(b).app('hello', { ...HELLO, name: 'a secret name' });
  const said = JSON.stringify(b.requests);
  assert.ok(!said.includes(parseDeviceLink(link).code));
  assert.ok(!said.includes(devicesOf(b)[0].token));
  assert.ok(!said.includes('a secret name'));
});

test('a code works for one device only, though that one may ask again', async () => {
  const [a, b, c] = [makeDevice('A'), makeDevice('B'), makeDevice('C')];
  for (const d of [a, b, c]) d.use('@/lib/devices/rpc').startDeviceRpc();
  const { link } = await a.use('@/lib/devices/pairing').makePairCode('full');
  const use = (d) => d.use('@/lib/devices/pairing').pairDevice(d.use('@/lib/devices/pairing').parseDeviceLink(link));
  await use(b);
  await use(b);
  await assert.rejects(() => use(c), /used already/);
  assert.equal(devicesOf(a).length, 1);
  assert.equal(devicesOf(c).length, 0);
});

test('a code that ran out, was taken back or is wrong pairs nothing', async (t) => {
  const [a, b] = [makeDevice('A'), makeDevice('B')];
  for (const d of [a, b]) d.use('@/lib/devices/rpc').startDeviceRpc();
  const pairing = a.use('@/lib/devices/pairing');
  const { parseDeviceLink, pairDevice } = b.use('@/lib/devices/pairing');
  const link = parseDeviceLink((await pairing.makePairCode('full')).link);
  await assert.rejects(() => pairDevice({ ...link, code: '0'.repeat(32) }), /isn’t right/);
  await assert.rejects(() => pairDevice({ ...link, id: 'someone-else' }), /isn’t right|reach/);
  const real = Date.now;
  t.mock.method(Date, 'now', () => real() + 11 * 60_000);
  await assert.rejects(() => pairDevice(link), /run out/);
  t.mock.restoreAll();
  pairing.endPairCode();
  await assert.rejects(() => pairDevice(link), /run out|reach/);
  assert.equal(devicesOf(a).length + devicesOf(b).length, 0);
});

test('links from other versions and other things are told apart', () => {
  const { parseDeviceLink, deviceLink } = makeDevice('A').use('@/lib/devices/pairing');
  const link = { id: 'x', name: 'Dé’s & PC', os: 'windows', code: 'ab'.repeat(16), access: 'full', urls: ['http://192.168.1.5:8791', 'http://100.64.0.2:8791'] };
  assert.deepEqual(parseDeviceLink(deviceLink(link)), link);
  assert.throws(() => parseDeviceLink('clanker://pair?kind=device&id=x&code=abc&url=http://1.2.3.4:1'), /another version/);
  assert.equal(parseDeviceLink('https://example.com'), null);
  assert.equal(parseDeviceLink(deviceLink({ ...link, urls: ['javascript:alert(1)'] })), null);
});

test('a changed, repeated or unsealed request is refused', async () => {
  const [a, b] = [makeDevice('A'), makeDevice('B')];
  await pair(a, b);
  const to = client(b);
  b.tamper = (request, other) => {
    if (!request.path.startsWith('/v1/app/')) return null;
    const body = JSON.parse(request.body);
    return other.receive({ ...request, body: JSON.stringify({ ...body, sealed: `A${body.sealed.slice(1)}` }) });
  };
  await assert.rejects(() => to.app('hello', HELLO), /signature|Body/i);
  // One request's answer can't stand in for another's, nor one method's for another.
  let kept;
  b.tamper = async (request, other) => {
    const res = await other.receive(request);
    if (!request.path.startsWith('/v1/app/')) return res;
    const before = kept;
    kept ??= res;
    return before ?? res;
  };
  await to.app('hello', HELLO);
  await assert.rejects(() => to.app('hello', HELLO));
  b.tamper = async (request, other) => {
    const res = await other.receive(request);
    return request.path.startsWith('/v1/app/') ? other.receive(request) : res;
  };
  await assert.rejects(() => to.app('hello', HELLO), /used already/i);
  b.tamper = undefined;
  const { answer } = a.use('@/lib/devices/rpc');
  assert.equal((await answer({ id: '1', method: 'hello', peerId: idOf(b), body: { name: 'plain' } })).status, 426);
  assert.equal((await answer({ id: '1', method: 'hello', peerId: 'stranger', body: {} })).status, 401);
  assert.equal((await answer({ id: '1', method: 'hello', peerId: null, body: {} })).status, 401);
});

test('a device paired for syncing only can’t run chats', async () => {
  const [a, b] = [makeDevice('A'), makeDevice('B')];
  await pair(a, b, 'sync');
  await assert.rejects(() => client(b).app('models.list', {}), /only syncs/);
  await a.use('@/lib/devices/pairing').setAccess(idOf(b), 'full');
  assert.deepEqual((await client(b).app('models.list', {})).endpoints, []);
});

test('a device whose clock is far off is still understood', async () => {
  const [a, b] = [makeDevice('A'), makeDevice('B', { slow: 3 * 3600_000 })];
  await pair(a, b);
  assert.equal((await client(b).app('hello', HELLO)).name, 'A');
  assert.equal((await client(a).app('hello', HELLO)).name, 'B');
});

test('unpairing ends it on both', async () => {
  const [a, b] = [makeDevice('A'), makeDevice('B')];
  await pair(a, b);
  await b.use('@/lib/devices/pairing').unpair(idOf(a));
  assert.equal(devicesOf(b).length, 0);
  await until(() => devicesOf(a).length === 0, 'the other device to forget');
  assert.equal(a.host.peers.length, 0);
  assert.equal(a.host.on, false);
});
