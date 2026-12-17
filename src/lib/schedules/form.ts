import { CronError, instantToWall, parseCron, validTimeZone, wallToInstant, type Cron, type When } from './cron';

/**
 * When a schedule runs, as its form has it: how often, and the fields that go with that. Anything
 * the form has no choice for is kept as its cron expression. No imports but ./cron, for the tests.
 */

export type Repeat = 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'hourly' | 'once' | 'custom';

export type WhenForm = {
  repeat: Repeat;
  /** As typed; parseTime reads it. */
  time: string;
  /** Minutes past the hour, for every hour. As typed. */
  minute: string;
  /** Days of the week, Sunday 0. */
  days: number[];
  monthDay: number;
  /** "YYYY-MM-DD" in the schedule's time zone, for once. */
  date: string;
  cron: string;
};

const pad = (n: number) => String(n).padStart(2, '0');

/** Reads a time of day as people type it ("8", "8:30", "0830", "20.15", "8 pm"), as minutes since midnight; null when it isn't one. */
export function parseTime(text: string): number | null {
  const m = /^(\d{1,2})(?:[:.h ]?(\d{2}))?\s*([ap])?\.?(?:m\.?)?$/i.exec(text.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0);
  } else if (/m/i.test(text)) return null;
  return h > 23 || min > 59 ? null : h * 60 + min;
}

export const timeText = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

/** The date in `tz` at instant `t`, as "YYYY-MM-DD". */
export const dateIn = (t: number, tz: string) => new Date(instantToWall(t, tz)).toISOString().slice(0, 10);

/** The form a new schedule starts from: every day at the next whole hour. */
export function newWhen(now: number, tz: string): WhenForm {
  const next = instantToWall(now, tz) + 3_600_000;
  const d = new Date(next);
  return {
    repeat: 'daily',
    time: `${pad(d.getUTCHours())}:00`,
    minute: '0',
    days: [d.getUTCDay()],
    monthDay: d.getUTCDate(),
    date: d.toISOString().slice(0, 10),
    cron: `0 ${d.getUTCHours()} * * *`,
  };
}

/** The form for a schedule's time. */
export function formOf(when: When, tz: string, now: number): WhenForm {
  const base = newWhen(now, tz);
  if ('at' in when) {
    const wall = new Date(instantToWall(when.at, tz)).toISOString();
    return { ...base, repeat: 'once', date: wall.slice(0, 10), time: wall.slice(11, 16) };
  }
  const form = { ...base, cron: when.cron };
  let c: Cron;
  try {
    c = parseCron(when.cron);
  } catch {
    return { ...form, repeat: 'custom' };
  }
  const { minute, hour, dom, month, dow } = c;
  if (minute.values.length !== 1 || !month.any) return { ...form, repeat: 'custom' };
  if (hour.any && dom.any && dow.any) return { ...form, repeat: 'hourly', minute: String(minute.values[0]) };
  if (hour.values.length !== 1) return { ...form, repeat: 'custom' };
  const timed = { ...form, time: timeText(hour.values[0] * 60 + minute.values[0]) };
  if (dom.any && dow.any) return { ...timed, repeat: 'daily' };
  if (dom.any) return { ...timed, days: dow.values, repeat: dow.values.join() === '1,2,3,4,5' ? 'weekdays' : 'weekly' };
  if (dow.any && dom.values.length === 1) return { ...timed, monthDay: dom.values[0], repeat: 'monthly' };
  return { ...form, repeat: 'custom' };
}

/** The time the form asks for, or an Error saying what to fix. */
export function whenOf(f: WhenForm, tz: string, now: number): When {
  if (!validTimeZone(tz)) throw new Error(`“${tz}” isn’t a time zone this device knows. Use a name such as Asia/Singapore.`);
  if (f.repeat === 'custom') {
    try {
      parseCron(f.cron);
    } catch (e) {
      throw e instanceof CronError ? new Error(e.message) : e;
    }
    return { cron: f.cron.trim() };
  }
  if (f.repeat === 'hourly') {
    const m = /^\d{1,2}$/.test(f.minute.trim()) ? Number(f.minute) : NaN;
    if (!(m <= 59)) throw new Error('Minutes past the hour go from 0 to 59.');
    return { cron: `${m} * * * *` };
  }
  const t = parseTime(f.time);
  if (t === null) throw new Error('Enter a time such as 08:30 or 8:30 pm.');
  const at = `${t % 60} ${Math.floor(t / 60)}`;
  switch (f.repeat) {
    case 'daily':
      return { cron: `${at} * * *` };
    case 'weekdays':
      return { cron: `${at} * * 1-5` };
    case 'weekly':
      if (!f.days.length) throw new Error('Choose at least one day.');
      return { cron: `${at} * * ${[...f.days].sort((a, b) => a - b).join(',')}` };
    case 'monthly':
      if (!(f.monthDay >= 1 && f.monthDay <= 31)) throw new Error('Days of the month go from 1 to 31.');
      return { cron: `${at} ${f.monthDay} * *` };
    case 'once': {
      const instant = wallToInstant(Date.parse(`${f.date}T00:00:00Z`) + t * 60_000, tz);
      if (!Number.isFinite(instant)) throw new Error('Choose a date.');
      if (instant <= now) throw new Error('That time has passed. Choose a later one.');
      return { at: instant };
    }
  }
}

/** A name for a schedule left without one: the start of its instruction. */
export function nameFrom(prompt: string) {
  const line = prompt.trim().split('\n')[0].trim();
  return line.length > 60 ? `${line.slice(0, 60).trimEnd()}…` : line;
}
