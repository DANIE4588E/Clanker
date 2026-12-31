// WhatsApp linked on a phone itself (src/lib/whatsapp, modules/clanker-whatsapp), and each device
// keeping a link of its own. The client's rules are tested in desktop/whatsapp.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDevice, pair, until } from './devices.mjs';

/** A phone whose library answers with `answers[what](body)`; an Error thrown there comes back as its message. */
function phone(answers = {}, available = true) {
  const calls = [];
  const shown = [];
  const ClankerWhatsApp = {
    available: () => available,
    async call(what, body) {
      calls.push([what, JSON.parse(body)]);
      try {
        return JSON.stringify({ value: answers[what]?.(JSON.parse(body)) ?? { ok: true } });
      } catch (e) {
        return JSON.stringify({ error: e.message });
      }
    },
    keepLinking: async (title) => void shown.push(title),
    stopLinking: async () => void shown.push(null),
  };
  const d = makeDevice('Phone', { native: { 'modules/clanker-whatsapp': { ClankerWhatsApp } } });
  return { d, calls, shown, lib: d.use('@/lib/whatsapp'), plugins: () => d.use('@/store/plugins').usePlugins.getState() };
}

const status = (state, more = {}) => ({ state, qr: null, code: null, account: null, error: null, history: null, messages: 0, ...more });

test('a phone links by number through its own library', async () => {
  const p = phone({ status: () => status('qr', { code: 'ABCD1234' }) });
  assert.equal(p.lib.canLinkWhatsApp(), true);
  await p.lib.linkWhatsApp('6591234567');
  assert.equal((await p.lib.whatsappStatus()).code, 'ABCD1234');
  assert.deepEqual(p.calls, [['link', { phone: '6591234567' }], ['status', {}]]);
  p.lib.showLinkCode('ABCD-1234');
  p.lib.hideLinkCode();
  assert.deepEqual(p.shown, ['WhatsApp code: ABCD-1234', null]);
});

test('what the library refuses is said in its own words, and a link that ended shows on the plugin', async () => {
  const p = phone({
    status: () => status('loggedOut'),
    chats: () => {
      throw new Error('WhatsApp isn’t linked on this device.');
    },
  });
  p.plugins().setAccount('whatsapp', { name: '+65', scopes: [], connectedAt: 1 });
  p.plugins().install('whatsapp');
  assert.equal(p.lib.whatsappReady(), true);
  await assert.rejects(p.lib.whatsappChats('', 5), { message: 'WhatsApp isn’t linked on this device.' });
  assert.equal(p.lib.whatsappReady(), false);
});

test('a phone sends files up to 20 MiB', async () => {
  const p = phone({ attachment: () => ({ id: 'x', text: 'Clanker: a' }), status: () => status('connected') });
  const send = (bytes) => p.lib.whatsappSend({ key: 'k', chat: 'c', text: 'a', attachment: { name: 'a.pdf', data: 'A'.repeat(Math.ceil(bytes / 3) * 4), document: true } });
  assert.equal((await send(1000)).id, 'x');
  await assert.rejects(send(21 * 1024 * 1024), /up to 20 MiB/);
  assert.equal(p.calls.filter(([what]) => what === 'attachment').length, 1);
});

test('a build without the library doesn’t offer it', async () => {
  const p = phone({}, false);
  assert.equal(p.lib.canLinkWhatsApp(), false);
  await assert.rejects(p.lib.linkWhatsApp('6591234567'), /can’t link WhatsApp/);
  assert.deepEqual(p.calls, []);
});

test('adding or removing it on one device leaves the others alone', async () => {
  const [a, b] = [makeDevice('Phone'), makeDevice('PC')];
  await pair(a, b);
  const plugins = (d) => d.use('@/store/plugins').usePlugins.getState();
  const sync = () => a.use('@/lib/devices/sync').syncWith(b.use('@/store/devices').selfDeviceId());
  plugins(a).install('whatsapp');
  plugins(a).install('weather');
  await sync();
  await until(() => plugins(b).installed.weather, 'the weather plugin');
  assert.equal(plugins(b).installed.whatsapp, undefined);

  plugins(b).install('whatsapp');
  await sync();
  plugins(a).uninstall(['whatsapp', 'weather']);
  await sync();
  await until(() => !plugins(b).installed.weather, 'the weather plugin to go');
  assert.ok(plugins(b).installed.whatsapp);
});
