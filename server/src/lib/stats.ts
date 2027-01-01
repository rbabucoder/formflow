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

// ---------- View / start counters ----------
// Every widget load is a view. Writing each one straight to the database would turn a traffic spike into
// thousands of writes on the same rows, so counts are added up in memory and saved in one go every few seconds.

type Counts = { views: number; starts: number };
const pending = new Map<string, Counts>(); // key: formId|day
let flushing: Promise<void> | null = null;

/** Counts a form view or a "started filling" event for today. Instant; saved by flushStats(). */
export function bumpStat(formId: string, kind: 'views' | 'starts'): void {
  const key = `${formId}|${dayKey(new Date())}`;
  const c = pending.get(key) ?? { views: 0, starts: 0 };
  c[kind]++;
  pending.set(key, c);
}

/** Saves buffered counts (daily stats + the form's total views). Safe to call any time; never throws. */
export function flushStats(): Promise<void> {
  if (flushing) return flushing.then(() => (pending.size ? flushStats() : undefined));
  if (!pending.size) return Promise.resolve();
  const batch = [...pending.entries()];
  pending.clear();
  flushing = (async () => {
    const totals = new Map<string, number>();
    for (const [key, c] of batch) {
      const [formId, day] = key.split('|') as [string, string];
      if (c.views) totals.set(formId, (totals.get(formId) ?? 0) + c.views);
      try {
        await prisma.formDailyStat.upsert({
          where: { formId_day: { formId, day } },
          create: { formId, day, views: c.views, starts: c.starts },
          update: { views: { increment: c.views }, starts: { increment: c.starts } },
        });
      } catch {
        // Form deleted in the meantime (or a rare unique race): drop this row's counts.
      }
    }
    for (const [formId, n] of totals) {
      await prisma.form.update({ where: { id: formId }, data: { viewCount: { increment: n } } }).catch(() => undefined);
    }
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

export function startStatsFlusher(everyMs = 5000): () => Promise<void> {
  const timer = setInterval(() => void flushStats(), everyMs);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await flushStats();
  };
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
