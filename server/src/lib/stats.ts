import { config } from '../config.js';
import { prisma } from '../db.js';

const dayFormatters = new Map<string, Intl.DateTimeFormat>();

/** Calendar day (YYYY-MM-DD) of a moment in the company's timezone. */
export function dayKey(date: Date, tz = config.APP_TIMEZONE): string {
  let f = dayFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFormatters.set(tz, f);
  }
  return f.format(date);
}

export type Interval = 'day' | 'week' | 'month' | 'year';

/** Bucket label for a day key: the day itself, the Monday of its week, YYYY-MM, or YYYY. */
export function bucketOf(day: string, interval: Interval): string {
  if (interval === 'day') return day;
  if (interval === 'month') return day.slice(0, 7);
  if (interval === 'year') return day.slice(0, 4);
  const d = new Date(`${day}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

/** Every bucket between two day keys (inclusive), in order, so charts show empty periods as zero. */
export function bucketRange(fromDay: string, toDay: string, interval: Interval): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const d = new Date(`${fromDay}T00:00:00Z`);
  const end = new Date(`${toDay}T00:00:00Z`);
  let guard = 0;
  while (d <= end && guard++ < 4000) {
    const b = bucketOf(d.toISOString().slice(0, 10), interval);
    if (!seen.has(b)) {
      seen.add(b);
      out.push(b);
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** Counts a form view or a "started filling" event for today. Never throws. */
export async function bumpStat(formId: string, kind: 'views' | 'starts'): Promise<void> {
  const day = dayKey(new Date());
  try {
    await prisma.formDailyStat.upsert({
      where: { formId_day: { formId, day } },
      create: { formId, day, [kind]: 1 },
      update: { [kind]: { increment: 1 } },
    });
  } catch {
    // Two first-of-the-day upserts can race on the unique key; the retry hits the update branch.
    await prisma.formDailyStat
      .update({ where: { formId_day: { formId, day } }, data: { [kind]: { increment: 1 } } })
      .catch(() => undefined);
  }
}

const offsetFormatters = new Map<string, Intl.DateTimeFormat>();
function tzOffsetMs(date: Date, tz: string): number {
  let f = offsetFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    offsetFormatters.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour! % 24, +p.minute!, +p.second!);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** The instant a calendar day (YYYY-MM-DD) starts in the given timezone. */
export function startOfDay(day: string, tz = config.APP_TIMEZONE): Date {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const utc = Date.UTC(y, m - 1, d);
  let t = utc - tzOffsetMs(new Date(utc), tz);
  t = utc - tzOffsetMs(new Date(t), tz);
  return new Date(t);
}

/** Adds days to a day key. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
