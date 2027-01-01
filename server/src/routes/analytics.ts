import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit, authContext, can, hasPermission, orgIdOf, requireAuth } from '../auth.js';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { LEAD_STATUSES, STATUS_LABELS, type LeadStatus } from '../lib/crm.js';
import { safeFileName, toCsv } from '../lib/csv.js';
import { HttpError, notFound } from '../lib/errors.js';
import { addDays, bucketOf, bucketRange, dayKey, flushStats, startOfDay, type Interval } from '../lib/stats.js';
import { leadListSchema, queryLeads } from './leads.js';

const blank = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === '' || v === null ? undefined : v), schema.optional());
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Date ranges are whole calendar days in the company's timezone (APP_TIMEZONE), inclusive. */
const rangeSchema = z
  .object({
    from: blank(z.string().regex(DAY, 'Use YYYY-MM-DD')),
    to: blank(z.string().regex(DAY, 'Use YYYY-MM-DD')),
    compareFrom: blank(z.string().regex(DAY, 'Use YYYY-MM-DD')),
    compareTo: blank(z.string().regex(DAY, 'Use YYYY-MM-DD')),
    formId: blank(z.string().max(64)),
    interval: z.enum(['day', 'week', 'month', 'year']).optional(),
  })
  .superRefine((q, ctx) => {
    if (q.from && q.to && q.from > q.to) ctx.addIssue({ code: 'custom', path: ['to'], message: '"To" date must be after "From" date' });
    if (q.compareFrom && q.compareTo && q.compareFrom > q.compareTo) ctx.addIssue({ code: 'custom', path: ['compareTo'], message: 'Comparison "to" must be after "from"' });
  });

interface Range {
  fromDay: string;
  toDay: string;
  start: Date;
  end: Date; // exclusive
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const mkRange = (fromDay: string, toDay: string): Range => ({ fromDay, toDay, start: startOfDay(fromDay), end: startOfDay(addDays(toDay, 1)) });

function resolveRanges(q: z.infer<typeof rangeSchema>) {
  const today = dayKey(new Date());
  const toDay = q.to ?? today;
  const fromDay = q.from ?? addDays(toDay, -29);
  if (daysBetween(fromDay, toDay) > 3660) throw new HttpError(400, 'Choose a range of 10 years or less');
  const len = daysBetween(fromDay, toDay);
  const compare = q.compareFrom && q.compareTo ? mkRange(q.compareFrom, q.compareTo) : mkRange(addDays(fromDay, -(len + 1)), addDays(fromDay, -1));
  const interval: Interval = q.interval ?? (len <= 45 ? 'day' : len <= 200 ? 'week' : len <= 1100 ? 'month' : 'year');
  return { range: mkRange(fromDay, toDay), compare, interval };
}

async function assertForm(orgId: string, formId?: string) {
  if (formId && !(await prisma.form.findFirst({ where: { id: formId, orgId }, select: { id: true } }))) throw notFound('Form');
}

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);

/** Raw rows for one period: leads created in it, leads converted in it, and the daily view/start counters. */
async function loadPeriod(orgId: string, r: Range, formId?: string) {
  const formWhere = { orgId, ...(formId ? { id: formId } : {}) };
  const [leads, conversions, stats] = await Promise.all([
    prisma.submission.findMany({
      where: { form: formWhere, createdAt: { gte: r.start, lt: r.end } },
      select: { createdAt: true, status: true, source: true, formId: true, assigneeId: true },
      take: 500_000,
    }),
    prisma.submission.findMany({
      where: { form: formWhere, convertedAt: { gte: r.start, lt: r.end } },
      select: { convertedAt: true, formId: true },
      take: 500_000,
    }),
    prisma.formDailyStat.findMany({ where: { form: formWhere, day: { gte: r.fromDay, lte: r.toDay } }, select: { day: true, views: true, starts: true, formId: true } }),
  ]);
  return { leads, conversions, stats };
}
type Period = Awaited<ReturnType<typeof loadPeriod>>;

function totalsOf(p: Period) {
  const views = p.stats.reduce((a, s) => a + s.views, 0);
  const starts = p.stats.reduce((a, s) => a + s.starts, 0);
  const submissions = p.leads.length;
  const statusCounts = Object.fromEntries(LEAD_STATUSES.map((s) => [s, 0])) as Record<LeadStatus, number>;
  for (const l of p.leads) if (l.status in statusCounts) statusCounts[l.status as LeadStatus]++;
  // Starts are only counted by widget versions that report them; never show more incomplete than possible.
  const incomplete = Math.max(0, starts - submissions);
  return {
    views,
    starts,
    submissions,
    incomplete,
    completionRate: pct(submissions, Math.max(starts, submissions)),
    formConversionRate: pct(submissions, views),
    converted: statusCounts.converted,
    convertedInPeriod: p.conversions.length,
    leadConversionRate: pct(statusCounts.converted, submissions),
    statusCounts,
  };
}

function perForm(p: Period) {
  const m = new Map<string, { views: number; starts: number; submissions: number; converted: number }>();
  const get = (id: string) => {
    let v = m.get(id);
    if (!v) m.set(id, (v = { views: 0, starts: 0, submissions: 0, converted: 0 }));
    return v;
  };
  for (const s of p.stats) {
    const v = get(s.formId);
    v.views += s.views;
    v.starts += s.starts;
  }
  for (const l of p.leads) {
    const v = get(l.formId);
    v.submissions++;
    if (l.status === 'converted') v.converted++;
  }
  return m;
}

async function formRows(orgId: string, cur: Period, prev: Period, formId?: string) {
  const forms = await prisma.form.findMany({ where: { orgId, ...(formId ? { id: formId } : {}) }, select: { id: true, name: true, isActive: true, createdAt: true } });
  const a = perForm(cur);
  const b = perForm(prev);
  const zero = { views: 0, starts: 0, submissions: 0, converted: 0 };
  return forms
    .map((f) => {
      const c = a.get(f.id) ?? zero;
      const pv = b.get(f.id) ?? zero;
      return {
        id: f.id,
        name: f.name,
        isActive: f.isActive,
        views: c.views,
        starts: c.starts,
        submissions: c.submissions,
        incomplete: Math.max(0, c.starts - c.submissions),
        completionRate: pct(c.submissions, Math.max(c.starts, c.submissions)),
        conversionRate: pct(c.submissions, c.views),
        converted: c.converted,
        leadConversionRate: pct(c.converted, c.submissions),
        previous: { views: pv.views, submissions: pv.submissions, converted: pv.converted },
        change: pv.submissions ? Math.round(((c.submissions - pv.submissions) / pv.submissions) * 1000) / 10 : null,
      };
    })
    .sort((x, y) => y.submissions - x.submissions || y.conversionRate - x.conversionRate || x.name.localeCompare(y.name));
}

function timeseries(p: Period, r: Range, interval: Interval) {
  const buckets = bucketRange(r.fromDay, r.toDay, interval);
  const idx = new Map(buckets.map((b, i) => [b, i]));
  const rows = buckets.map((b) => ({ bucket: b, views: 0, starts: 0, submissions: 0, converted: 0 }));
  const at = (day: string) => rows[idx.get(bucketOf(day, interval)) ?? -1];
  for (const s of p.stats) {
    const row = at(s.day);
    if (row) {
      row.views += s.views;
      row.starts += s.starts;
    }
  }
  for (const l of p.leads) {
    const row = at(dayKey(l.createdAt));
    if (row) row.submissions++;
  }
  for (const c of p.conversions) {
    const row = at(dayKey(c.convertedAt!));
    if (row) row.converted++;
  }
  return rows;
}

function sources(p: Period) {
  const m = new Map<string, { leads: number; converted: number }>();
  for (const l of p.leads) {
    const k = l.source ?? 'Direct';
    const v = m.get(k) ?? { leads: 0, converted: 0 };
    v.leads++;
    if (l.status === 'converted') v.converted++;
    m.set(k, v);
  }
  return [...m.entries()]
    .map(([source, v]) => ({ source, leads: v.leads, converted: v.converted, conversionRate: pct(v.converted, v.leads) }))
    .sort((a, b) => b.leads - a.leads);
}

async function teamRows(orgId: string, r: Range, formId?: string) {
  const formWhere = { orgId, ...(formId ? { id: formId } : {}) };
  const [members, grouped, open, overdue] = await Promise.all([
    prisma.membership.findMany({ where: { orgId }, include: { user: { select: { id: true, name: true, email: true } }, role: { select: { name: true } } }, orderBy: { createdAt: 'asc' } }),
    prisma.submission.groupBy({ by: ['assigneeId', 'status'], where: { form: formWhere, createdAt: { gte: r.start, lt: r.end } }, _count: { _all: true } }),
    prisma.followUp.groupBy({ by: ['assigneeId'], where: { orgId, doneAt: null }, _count: { _all: true } }),
    prisma.followUp.groupBy({ by: ['assigneeId'], where: { orgId, doneAt: null, dueAt: { lt: new Date() } }, _count: { _all: true } }),
  ]);
  const rows = new Map<string | null, { id: string | null; name: string; email: string | null; role: string | null; assigned: number; byStatus: Record<LeadStatus, number>; openFollowUps: number; overdueFollowUps: number }>();
  const blankStatus = () => Object.fromEntries(LEAD_STATUSES.map((s) => [s, 0])) as Record<LeadStatus, number>;
  for (const m of members) rows.set(m.user.id, { id: m.user.id, name: m.user.name || m.user.email, email: m.user.email, role: m.role.name, assigned: 0, byStatus: blankStatus(), openFollowUps: 0, overdueFollowUps: 0 });
  rows.set(null, { id: null, name: 'Unassigned', email: null, role: null, assigned: 0, byStatus: blankStatus(), openFollowUps: 0, overdueFollowUps: 0 });
  for (const g of grouped) {
    const row = rows.get(g.assigneeId);
    if (!row) continue; // assignee who left the company
    row.assigned += g._count._all;
    if (g.status in row.byStatus) row.byStatus[g.status as LeadStatus] += g._count._all;
  }
  for (const g of open) {
    const row = rows.get(g.assigneeId);
    if (row) row.openFollowUps = g._count._all;
  }
  for (const g of overdue) {
    const row = rows.get(g.assigneeId);
    if (row) row.overdueFollowUps = g._count._all;
  }
  return [...rows.values()]
    .map((r2) => ({ ...r2, converted: r2.byStatus.converted, conversionRate: pct(r2.byStatus.converted, r2.assigned) }))
    .filter((r2) => r2.id !== null || r2.assigned > 0)
    .sort((a, b) => b.assigned - a.assigned || a.name.localeCompare(b.name));
}

export const analyticsRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireAuth);
  // Views are buffered in memory for a few seconds; include them.
  app.addHook('preHandler', async () => flushStats());

  app.get('/overview', { preHandler: can('analytics.view') }, async (req) => {
    const q = rangeSchema.parse(req.query);
    const orgId = orgIdOf(req);
    await assertForm(orgId, q.formId);
    const { range, compare, interval } = resolveRanges(q);
    const [cur, prev, allTime, allConverted, team] = await Promise.all([
      loadPeriod(orgId, range, q.formId),
      loadPeriod(orgId, compare, q.formId),
      prisma.submission.count({ where: { form: { orgId, ...(q.formId ? { id: q.formId } : {}) } } }),
      prisma.submission.count({ where: { form: { orgId, ...(q.formId ? { id: q.formId } : {}) }, status: 'converted' } }),
      teamRows(orgId, range, q.formId),
    ]);
    const forms = await formRows(orgId, cur, prev, q.formId);
    return {
      timezone: config.APP_TIMEZONE,
      range: { from: range.fromDay, to: range.toDay, interval },
      compare: { from: compare.fromDay, to: compare.toDay },
      totals: totalsOf(cur),
      previous: totalsOf(prev),
      allTime: { submissions: allTime, converted: allConverted, leadConversionRate: pct(allConverted, allTime) },
      series: timeseries(cur, range, interval),
      sources: sources(cur).slice(0, 10),
      topForms: forms.filter((f) => f.submissions > 0 || f.views > 0).slice(0, 8),
      team,
    };
  });

  app.get('/forms', { preHandler: can('analytics.view') }, async (req) => {
    const q = rangeSchema.parse(req.query);
    const orgId = orgIdOf(req);
    const { range, compare } = resolveRanges(q);
    const [cur, prev] = await Promise.all([loadPeriod(orgId, range), loadPeriod(orgId, compare)]);
    return {
      range: { from: range.fromDay, to: range.toDay },
      compare: { from: compare.fromDay, to: compare.toDay },
      forms: await formRows(orgId, cur, prev),
    };
  });
};

const REPORT_TYPES = ['forms', 'leads', 'conversions', 'daily', 'team'] as const;
type ReportType = (typeof REPORT_TYPES)[number];
const REPORT_TITLES: Record<ReportType, string> = {
  forms: 'Form-wise submissions',
  leads: 'Lead generation',
  conversions: 'Lead conversion',
  daily: 'Date-wise performance',
  team: 'Team performance',
};

async function buildReport(req: FastifyRequest, type: ReportType, q: z.infer<typeof rangeSchema>): Promise<{ header: string[]; rows: (string | number)[][] }> {
  const orgId = orgIdOf(req);
  await assertForm(orgId, q.formId);
  const { range, compare, interval } = resolveRanges(q);
  switch (type) {
    case 'forms': {
      const [cur, prev] = await Promise.all([loadPeriod(orgId, range, q.formId), loadPeriod(orgId, compare, q.formId)]);
      const rows = await formRows(orgId, cur, prev, q.formId);
      return {
        header: ['Form', 'Active', 'Views', 'Started', 'Submissions', 'Incomplete', 'Completion %', 'View→submit %', 'Converted', 'Lead conversion %', 'Previous period submissions', 'Change %'],
        rows: rows.map((f) => [f.name, f.isActive ? 'Yes' : 'No', f.views, f.starts, f.submissions, f.incomplete, f.completionRate, f.conversionRate, f.converted, f.leadConversionRate, f.previous.submissions, f.change ?? '']),
      };
    }
    case 'leads': {
      if (!hasPermission(req, 'responses.export')) throw new HttpError(403, 'Your role doesn\'t allow this. It needs the "Export responses" permission.');
      const lq = leadListSchema.parse({ formId: q.formId, from: range.start.toISOString(), to: new Date(range.end.getTime() - 1).toISOString(), sort: 'createdAt', dir: 'desc' });
      const { items } = await queryLeads(orgId, authContext(req).user.id, lq, true);
      return {
        header: ['Date', 'Form', 'Name', 'Email', 'Phone', 'Status', 'Assigned to', 'Source', 'Campaign', 'Next follow-up', 'Converted at'],
        rows: items.map((l) => [
          l.createdAt.toISOString(),
          l.formName,
          l.name ?? '',
          l.email ?? '',
          l.phone ?? '',
          STATUS_LABELS[l.status] ?? l.status,
          l.assignee ? l.assignee.name || l.assignee.email : '',
          l.source,
          l.campaign ?? '',
          l.nextFollowUpAt?.toISOString() ?? '',
          l.convertedAt?.toISOString() ?? '',
        ]),
      };
    }
    case 'conversions': {
      const cur = await loadPeriod(orgId, range, q.formId);
      const t = totalsOf(cur);
      const rows: (string | number)[][] = LEAD_STATUSES.map((s) => ['Status', STATUS_LABELS[s], t.statusCounts[s], pct(t.statusCounts[s], t.submissions), '']);
      for (const s of sources(cur)) rows.push(['Source', s.source, s.leads, pct(s.leads, t.submissions), s.conversionRate]);
      rows.push(['Total', 'All leads', t.submissions, 100, t.leadConversionRate]);
      return { header: ['Group', 'Name', 'Leads', 'Share %', 'Conversion %'], rows };
    }
    case 'daily': {
      const cur = await loadPeriod(orgId, range, q.formId);
      const series = timeseries(cur, range, interval);
      return {
        header: [interval === 'day' ? 'Date' : interval === 'week' ? 'Week starting' : interval === 'month' ? 'Month' : 'Year', 'Views', 'Started', 'Submissions', 'Incomplete', 'Converted'],
        rows: series.map((s) => [s.bucket, s.views, s.starts, s.submissions, Math.max(0, s.starts - s.submissions), s.converted]),
      };
    }
    case 'team': {
      const team = await teamRows(orgId, range, q.formId);
      return {
        header: ['Team member', 'Role', 'Email', 'Assigned leads', ...LEAD_STATUSES.map((s) => STATUS_LABELS[s]), 'Conversion %', 'Open follow-ups', 'Overdue follow-ups'],
        rows: team.map((m) => [m.name, m.role ?? '', m.email ?? '', m.assigned, ...LEAD_STATUSES.map((s) => m.byStatus[s]), m.conversionRate, m.openFollowUps, m.overdueFollowUps]),
      };
    }
  }
}

export const reportRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireAuth);
  app.addHook('preHandler', async () => flushStats());

  app.get('/:type', { preHandler: can('analytics.view'), config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { type } = z.object({ type: z.enum(REPORT_TYPES) }).parse(req.params);
    const parsed = z.object({ format: z.enum(['csv', 'json']).default('json') }).passthrough().parse(req.query);
    const q = rangeSchema.parse(req.query);
    const report = await buildReport(req, type, q);
    const { range } = resolveRanges(q);
    if (parsed.format === 'json') {
      return { type, title: REPORT_TITLES[type], from: range.fromDay, to: range.toDay, header: report.header, rows: report.rows };
    }
    await audit(req, 'report.downloaded', { meta: { report: REPORT_TITLES[type], from: range.fromDay, to: range.toDay, rows: report.rows.length } });
    const name = `${safeFileName(REPORT_TITLES[type], 'report')}-${range.fromDay}-to-${range.toDay}`;
    return reply
      .type('text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${name}.csv"`)
      .send(toCsv([report.header, ...report.rows]));
  });
};
