/**
 * When schedules come due: 5-field cron expressions ("minute hour day-of-month month day-of-week")
 * read in a time zone, and one-off times. No imports, so the tests can load it on its own.
 *
 * Fields take `*`, numbers, ranges `a-b`, steps `* /n` `a-b/n` `a/n`, lists `a,b`, month and day
 * names (`jan`, `mon`), and 7 for Sunday. `@hourly`, `@daily`, `@weekly`, `@monthly` and `@yearly`
 * work too. As in cron, when both day fields are restricted a day matches either.
 */

export type When = { cron: string } | { at: number };

type Field = { values: number[]; any: boolean };
export type Cron = { minute: Field; hour: Field; dom: Field; month: Field; dow: Field };

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const MACROS: Record<string, string> = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
};

export class CronError extends Error {}

function parseField(text: string, min: number, max: number, names: string[] | null, label: string): Field {
  const value = (s: string) => {
    const name = names?.indexOf(s.toLowerCase()) ?? -1;
    const n = name >= 0 ? name + (min === 1 ? 1 : 0) : /^\d+$/.test(s) ? Number(s) : NaN;
    // Sunday may be written 7.
    const v = label === 'day of week' && n === 7 ? 0 : n;
    if (!Number.isInteger(v) || v < min || v > (label === 'day of week' ? 6 : max)) throw new CronError(`"${s}" isn't a valid ${label} (${min}-${max}).`);
    return v;
  };
  const out = new Set<number>();
  let any = false;
  for (const part of text.split(',')) {
    if (!part) throw new CronError(`Empty item in the ${label} field.`);
    const [range, stepText] = part.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw new CronError(`"${stepText}" isn't a valid step in the ${label} field.`);
    let from: number;
    let to: number;
    if (range === '*') {
      from = min;
      to = label === 'day of week' ? 6 : max;
      if (step === 1) any = true;
    } else if (range.includes('-')) {
      const [a, b] = range.split('-');
      from = value(a);
      to = value(b);
      // "fri-sun" and "5-7" end on Sunday.
      if (label === 'day of week' && to === 0 && from > 0) to = 7;
      if (to < from) throw new CronError(`"${range}" runs backwards in the ${label} field.`);
    } else {
      from = value(range);
      // "5/15" means from 5 to the end, every 15.
      to = stepText === undefined ? from : label === 'day of week' ? 6 : max;
    }
    for (let v = from; v <= to; v += step) out.add(label === 'day of week' && v === 7 ? 0 : v);
  }
  return { values: [...out].sort((a, b) => a - b), any };
}

export function parseCron(expression: string): Cron {
  const text = expression.trim().toLowerCase();
  const expanded = MACROS[text] ?? text;
  const parts = expanded.split(/\s+/).filter(Boolean);
  if (parts.length !== 5) throw new CronError(`A cron expression has 5 fields (minute hour day month weekday); "${expression}" has ${parts.length}.`);
  return {
    minute: parseField(parts[0], 0, 59, null, 'minute'),
    hour: parseField(parts[1], 0, 23, null, 'hour'),
    dom: parseField(parts[2], 1, 31, null, 'day of month'),
    month: parseField(parts[3], 1, 12, MONTHS, 'month'),
    dow: parseField(parts[4], 0, 7, DAYS, 'day of week'),
  };
}

// ---- Time zones ------------------------------------------------------------------------------

const formatters = new Map<string, Intl.DateTimeFormat | null>();

function formatter(tz: string): Intl.DateTimeFormat | null {
  if (!formatters.has(tz)) {
    try {
      formatters.set(
        tz,
        new Intl.DateTimeFormat('en-US', {
          timeZone: tz,
          hourCycle: 'h23',
          year: 'numeric',
          month: 'numeric',
          day: 'numeric',
          hour: 'numeric',
          minute: 'numeric',
          second: 'numeric',
        })
      );
    } catch {
      formatters.set(tz, null);
    }
  }
  return formatters.get(tz)!;
}

/** Whether `tz` is a time zone this device knows. */
export const validTimeZone = (tz: string) => !!tz && formatter(tz) !== null;

/** This device's time zone, or UTC where it can't say. */
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** How far `tz`'s wall clock is ahead of UTC at instant `t`, in ms. Unknown zones use the device's own. */
function offsetAt(t: number, tz: string): number {
  const f = formatter(tz);
  if (!f) return -new Date(t).getTimezoneOffset() * 60_000;
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(t))) if (part.type !== 'literal') p[part.type] = Number(part.value);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour === 24 ? 0 : p.hour, p.minute, p.second);
  return wall - Math.floor(t / 1000) * 1000;
}

/** The instant a wall-clock time in `tz` happens. In a gap (clocks going forward) it's moved on by the gap. */
export function wallToInstant(wall: number, tz: string): number {
  let t = wall - offsetAt(wall, tz);
  // Twice settles it across an offset change.
  t = wall - offsetAt(t, tz);
  const again = wall - offsetAt(t, tz);
  return Math.min(t, again);
}

/** The wall-clock time in `tz` at instant `t`, as a UTC-based number for date arithmetic. */
export const instantToWall = (t: number, tz: string) => t + offsetAt(t, tz);

// ---- Finding times ---------------------------------------------------------------------------

const DAY = 86_400_000;
/** How many days to look through: enough for 29 February with a weekday. */
const MAX_DAYS = 366 * 8;

function dayMatches(c: Cron, wallDay: number) {
  const d = new Date(wallDay);
  if (!c.month.values.includes(d.getUTCMonth() + 1)) return false;
  const dom = c.dom.values.includes(d.getUTCDate());
  const dow = c.dow.values.includes(d.getUTCDay());
  if (c.dom.any && c.dow.any) return true;
  if (c.dom.any) return dow;
  if (c.dow.any) return dom;
  return dom || dow;
}

/** The first time after `from` (ms) the cron comes due in `tz`, or null when it never does. */
export function cronNextAfter(c: Cron, tz: string, from: number): number | null {
  const startWall = instantToWall(from, tz);
  let day = Math.floor(startWall / DAY) * DAY;
  for (let i = 0; i < MAX_DAYS; i++, day += DAY) {
    if (!dayMatches(c, day)) continue;
    for (const h of c.hour.values) {
      for (const m of c.minute.values) {
        const t = wallToInstant(day + h * 3_600_000 + m * 60_000, tz);
        if (t > from) return t;
      }
    }
  }
  return null;
}

/** The last time at or before `at` (ms) the cron came due in `tz`, or null. Looks back at most `maxDays`. */
export function cronLastAtOrBefore(c: Cron, tz: string, at: number, maxDays = MAX_DAYS): number | null {
  const endWall = instantToWall(at, tz);
  let day = Math.floor(endWall / DAY) * DAY;
  for (let i = 0; i <= maxDays; i++, day -= DAY) {
    if (!dayMatches(c, day)) continue;
    for (let hi = c.hour.values.length - 1; hi >= 0; hi--) {
      for (let mi = c.minute.values.length - 1; mi >= 0; mi--) {
        const t = wallToInstant(day + c.hour.values[hi] * 3_600_000 + c.minute.values[mi] * 60_000, tz);
        if (t <= at) return t;
      }
    }
  }
  return null;
}

/** The next time after `from` a schedule comes due, or null when it won't again. */
export function nextRun(when: When, tz: string, from: number): number | null {
  if ('at' in when) return when.at > from ? when.at : null;
  return cronNextAfter(parseCron(when.cron), tz, from);
}

/** The next `count` times after `from`. */
export function nextRuns(when: When, tz: string, from: number, count: number): number[] {
  const out: number[] = [];
  let t = from;
  for (let i = 0; i < count; i++) {
    const next = nextRun(when, tz, t);
    if (next === null) break;
    out.push(next);
    t = next;
  }
  return out;
}

/**
 * The latest time a schedule came due that's after `since` and at or before `now`, no longer ago
 * than `window` ms; null when there's none to run.
 */
export function dueSlot(when: When, tz: string, since: number, now: number, window: number): number | null {
  if ('at' in when) return when.at <= now && when.at > since && when.at >= now - window ? when.at : null;
  const last = cronLastAtOrBefore(parseCron(when.cron), tz, now, Math.ceil(window / DAY) + 1);
  return last !== null && last > since && last >= now - window ? last : null;
}

// ---- Saying it -------------------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, '0');
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function list(words: string[]) {
  return words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

function ordinal(n: number) {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
  return `${n}${s}`;
}

/** A schedule in plain words: "Weekdays at 08:00", "Every 15 minutes", "Once on 18 Dec 2026, 09:00". */
export function describeWhen(when: When, tz?: string): string {
  if ('at' in when) {
    let text: string;
    try {
      text = new Date(when.at).toLocaleString('en-GB', {
        ...(tz && validTimeZone(tz) ? { timeZone: tz } : {}),
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
    } catch {
      text = new Date(when.at).toISOString();
    }
    return `Once on ${text}`;
  }
  let c: Cron;
  try {
    c = parseCron(when.cron);
  } catch {
    return `Cron "${when.cron}"`;
  }
  const { minute, hour, dom, month, dow } = c;
  const fixedTime = minute.values.length === 1 && hour.values.length >= 1 && !hour.any && hour.values.length <= 3;
  const times = fixedTime ? list(hour.values.map((h) => `${pad(h)}:${pad(minute.values[0])}`)) : null;

  let days: string;
  const weekdays = dow.values.join() === '1,2,3,4,5';
  const weekend = dow.values.join() === '0,6';
  if (dom.any && dow.any) days = 'Every day';
  else if (dom.any && weekdays) days = 'Weekdays';
  else if (dom.any && weekend) days = 'Weekends';
  else if (dom.any) days = `Every ${list(dow.values.map((d) => DAY_NAMES[d]))}`;
  else if (dow.any) days = `On the ${list(dom.values.map(ordinal))}`;
  else days = `On the ${list(dom.values.map(ordinal))} or ${list(dow.values.map((d) => DAY_NAMES[d]))}`;
  const months = month.any ? (dom.any ? '' : ' of every month') : ` in ${list(month.values.map((m) => MONTH_NAMES[m - 1]))}`;

  if (times) return `${days}${months} at ${times}`;
  // Every n minutes or hours, every day.
  if (dom.any && dow.any && month.any) {
    const step = (f: Field, size: number) => {
      const v = f.values;
      if (v.length < 2) return null;
      const s = v[1] - v[0];
      return v.every((x, i) => x === v[0] + i * s) && v[0] < s && size % s === 0 ? s : null;
    };
    if (hour.any && minute.any) return 'Every minute';
    if (hour.any) {
      if (minute.values.length === 1) return `Every hour at :${pad(minute.values[0])}`;
      const s = step(minute, 60);
      if (s) return `Every ${s} minutes`;
    }
    if (minute.values.length === 1) {
      const s = step(hour, 24);
      if (s) return `Every ${s} hours at :${pad(minute.values[0])}`;
    }
  }
  return `Cron "${when.cron}"`;
}
