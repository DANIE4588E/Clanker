import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const nodeRequire = createRequire(path.join(root, 'package.json'));
const ts = nodeRequire('typescript');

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

const cron = load('schedules/cron.ts');
const iso = (t) => new Date(t).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

test('parses fields, names, ranges, steps and macros', () => {
  const c = cron.parseCron('*/15 9-17 * jan-mar mon-fri');
  assert.deepEqual(c.minute.values, [0, 15, 30, 45]);
  assert.deepEqual(c.hour.values, [9, 10, 11, 12, 13, 14, 15, 16, 17]);
  assert.deepEqual(c.month.values, [1, 2, 3]);
  assert.deepEqual(c.dow.values, [1, 2, 3, 4, 5]);
  assert.equal(c.dom.any, true);
  assert.deepEqual(cron.parseCron('0 0 * * 7').dow.values, [0]);
  assert.deepEqual(cron.parseCron('0 0 * * fri-sun').dow.values, [0, 5, 6]);
  assert.deepEqual(cron.parseCron('5/20 * * * *').minute.values, [5, 25, 45]);
  assert.deepEqual(cron.parseCron('@daily').hour.values, [0]);
});

test('rejects bad expressions with a clear message', () => {
  assert.throws(() => cron.parseCron('* * * *'), /5 fields/);
  assert.throws(() => cron.parseCron('60 * * * *'), /minute/);
  assert.throws(() => cron.parseCron('* 24 * * *'), /hour/);
  assert.throws(() => cron.parseCron('* * 0 * *'), /day of month/);
  assert.throws(() => cron.parseCron('* * * * */0'), /step/);
  assert.throws(() => cron.parseCron('5-1 * * * *'), /backwards/);
});

test('next run in UTC and in a time zone', () => {
  const from = Date.UTC(2026, 11, 17, 13, 10); // Thu 17 Dec 2026 13:10Z
  assert.equal(iso(cron.nextRun({ cron: '0 8 * * *' }, 'UTC', from)), '2026-12-18T08:00:00.000Z');
  // 08:00 in Singapore (UTC+8) is 00:00Z.
  assert.equal(iso(cron.nextRun({ cron: '0 8 * * *' }, 'Asia/Singapore', from)), '2026-12-18T00:00:00.000Z');
  // Weekdays only: from Friday evening Singapore time, next is Monday.
  const friEvening = Date.UTC(2026, 11, 18, 12, 0); // Fri 20:00 SGT
  assert.equal(iso(cron.nextRun({ cron: '30 9 * * 1-5' }, 'Asia/Singapore', friEvening)), '2026-12-21T01:30:00.000Z');
  // Strictly after.
  const exactly = Date.UTC(2026, 11, 18, 8, 0);
  assert.equal(iso(cron.nextRun({ cron: '0 8 * * *' }, 'UTC', exactly)), '2026-12-19T08:00:00.000Z');
});

test('dom and dow both restricted match either', () => {
  const from = Date.UTC(2026, 0, 1, 12); // Thu 1 Jan 2026
  // The 13th or a Friday: Friday 2 Jan comes first.
  assert.equal(iso(cron.nextRun({ cron: '0 0 13 * 5' }, 'UTC', from)), '2026-01-02T00:00:00.000Z');
});

test('29 February is found years ahead', () => {
  const from = Date.UTC(2026, 2, 1);
  assert.equal(iso(cron.nextRun({ cron: '0 12 29 2 *' }, 'UTC', from)), '2028-02-29T12:00:00.000Z');
});

test('daylight saving: wall-clock time holds across the change', () => {
  const tz = 'America/New_York';
  // 9:00 New York: EST (UTC-5) before 8 Mar 2026, EDT (UTC-4) after.
  const runs = cron.nextRuns({ cron: '0 9 * * *' }, tz, Date.UTC(2026, 2, 6, 15), 3);
  assert.deepEqual(runs.map(iso), ['2026-03-07T14:00:00.000Z', '2026-03-08T13:00:00.000Z', '2026-03-09T13:00:00.000Z']);
  // 2:30 doesn't exist on 8 Mar: it still runs once that day, moved on by the gap.
  const gap = cron.nextRun({ cron: '30 2 * * *' }, tz, Date.UTC(2026, 2, 8, 5));
  assert.ok(gap !== null && gap > Date.UTC(2026, 2, 8, 5) && gap < Date.UTC(2026, 2, 9, 0), iso(gap));
  // 1:30 happens twice on 1 Nov: once is enough, and the next is the day after.
  const first = cron.nextRun({ cron: '30 1 * * *' }, tz, Date.UTC(2026, 10, 1, 4));
  const second = cron.nextRun({ cron: '30 1 * * *' }, tz, first);
  assert.ok(second - first >= 23 * HOUR, `${iso(first)} then ${iso(second)}`);
});

test('nextRuns are strictly increasing', () => {
  const runs = cron.nextRuns({ cron: '*/20 * * * *' }, 'Europe/London', Date.UTC(2026, 2, 29, 0, 5), 10);
  assert.equal(runs.length, 10);
  for (let i = 1; i < runs.length; i++) assert.ok(runs[i] > runs[i - 1]);
});

test('dueSlot: catch-up window, skip grace, and nothing before `since`', () => {
  const when = { cron: '0 8 * * *' };
  const now = Date.UTC(2026, 11, 18, 10, 0);
  const eight = Date.UTC(2026, 11, 18, 8, 0);
  // Missed by two hours: in a 24-hour window, not in a 2-minute one.
  assert.equal(cron.dueSlot(when, 'UTC', 0, now, DAY), eight);
  assert.equal(cron.dueSlot(when, 'UTC', 0, now, 2 * MIN), null);
  // Already ran for it.
  assert.equal(cron.dueSlot(when, 'UTC', eight, now, DAY), null);
  // Made after it was due.
  assert.equal(cron.dueSlot(when, 'UTC', Date.UTC(2026, 11, 18, 9), now, DAY), null);
  // Several missed: only the latest.
  assert.equal(cron.dueSlot({ cron: '0 * * * *' }, 'UTC', 0, now + 30 * MIN, DAY), Date.UTC(2026, 11, 18, 10, 0));
  // On time.
  assert.equal(cron.dueSlot(when, 'UTC', 0, eight + 20_000, 2 * MIN), eight);
  // One-off.
  assert.equal(cron.dueSlot({ at: eight }, 'UTC', 0, now, DAY), eight);
  assert.equal(cron.dueSlot({ at: eight }, 'UTC', eight, now, DAY), null);
  assert.equal(cron.dueSlot({ at: now + MIN }, 'UTC', 0, now, DAY), null);
});

test('describes schedules in plain words', () => {
  assert.equal(cron.describeWhen({ cron: '0 8 * * *' }), 'Every day at 08:00');
  assert.equal(cron.describeWhen({ cron: '30 9 * * 1-5' }), 'Weekdays at 09:30');
  assert.equal(cron.describeWhen({ cron: '0 10 * * sat,sun' }), 'Weekends at 10:00');
  assert.equal(cron.describeWhen({ cron: '0 8 * * mon' }), 'Every Monday at 08:00');
  assert.equal(cron.describeWhen({ cron: '0 9 1 * *' }), 'On the 1st of every month at 09:00');
  assert.equal(cron.describeWhen({ cron: '*/15 * * * *' }), 'Every 15 minutes');
  assert.equal(cron.describeWhen({ cron: '5 * * * *' }), 'Every hour at :05');
  assert.equal(cron.describeWhen({ cron: '0 */6 * * *' }), 'Every 6 hours at :00');
  assert.equal(cron.describeWhen({ cron: '0 8,20 * * *' }), 'Every day at 08:00 and 20:00');
  assert.match(cron.describeWhen({ at: Date.UTC(2026, 11, 18, 1) }, 'Asia/Singapore'), /^Once on 18 Dec 2026, 09:00$/);
  assert.equal(cron.describeWhen({ cron: 'nope' }), 'Cron "nope"');
});

// ---- Who runs it ---------------------------------------------------------------------------------

function loadClaims({ self = { id: 'm', desktop: true }, schedules = {} } = {}) {
  const slotTime = (slot) => (slot ? Number(slot.startsWith('manual:') ? slot.slice(7) : slot) || 0 : 0);
  return load('schedules/claims.ts', {
    'react-native': { Platform: { OS: 'android' } },
    '@/platform/desktop': { isDesktop: () => self.desktop },
    '@/store/devices': { selfDeviceId: () => self.id },
    '@/store/schedules': { slotTime, useSchedules: { getState: () => ({ schedules }) } },
  });
}

test('computers come before phones, then by id', () => {
  const { compareRank } = loadClaims();
  const line = [
    { id: 'b', platform: 'android' },
    { id: 'z', platform: 'desktop' },
    { id: 'a', platform: 'ios' },
    { id: 'c', platform: 'desktop' },
  ].sort(compareRank);
  assert.deepEqual(line.map((d) => d.id), ['c', 'z', 'a', 'b']);
});

test('claims: one device per slot', () => {
  const claims = loadClaims({ self: { id: 'm', desktop: true } });
  const claim = claims.scheduleHandlers['schedule.claim'];
  const phone = { id: 'p', platform: 'android' };
  const other = { id: 'q', platform: 'android' };
  // Granted to the first that asks, refused to another.
  assert.equal(claim({ id: 's', slot: '100' }, phone).ok, true);
  assert.equal(claims.takenElsewhere(claims.claimKey('s', '100')), true);
  assert.equal(claim({ id: 's', slot: '100' }, other).ok, false);
  assert.equal(claim({ id: 's', slot: '100' }, phone).ok, true);
  // A computer claiming here at the same time keeps it from a phone.
  claims.claiming.set(claims.claimKey('s', '200'), { lost: false });
  assert.equal(claim({ id: 's', slot: '200' }, phone).ok, false);
  // A phone claiming at the same time gives way to a computer.
  const onPhone = loadClaims({ self: { id: 'a', desktop: false } });
  onPhone.claiming.set(onPhone.claimKey('s', '200'), { lost: false });
  assert.equal(onPhone.scheduleHandlers['schedule.claim']({ id: 's', slot: '200' }, { id: 'z', platform: 'desktop' }).ok, true);
  assert.equal(onPhone.claiming.get(onPhone.claimKey('s', '200')).lost, true);
  // Running here, or already run, refuses.
  claims.runningHere.add(claims.claimKey('s', '300'));
  assert.equal(claim({ id: 's', slot: '300' }, phone).ok, false);
  const ran = loadClaims({ schedules: { s: { lastRun: { slot: '500' } } } });
  assert.equal(ran.scheduleHandlers['schedule.claim']({ id: 's', slot: '400' }, phone).ok, false);
  assert.equal(ran.scheduleHandlers['schedule.claim']({ id: 's', slot: '600' }, phone).ok, true);
});

test('time zones: valid and invalid', () => {
  assert.equal(cron.validTimeZone('Asia/Singapore'), true);
  assert.equal(cron.validTimeZone('Mars/Olympus'), false);
  assert.equal(typeof cron.deviceTimeZone(), 'string');
});
