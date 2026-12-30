import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../db.js';
import { HttpError, notFound } from './errors.js';
import type { FormField } from './fields.js';
import type { LeadMeta } from './leads.js';

/** Most rows a single query will scan when it must filter/sort on values inside the JSON data. */
export const SCAN_LIMIT = 50_000;
export const PAGE_SIZES = [10, 25, 50, 100] as const;

const blank = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === '' || v === null ? undefined : v), schema.optional());
const FIELD_ID = /^[a-z][a-z0-9_]{0,39}$/;
const bound = z.union([z.number(), z.string().max(30)]);

export const fieldFilterSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('contains'), value: z.string().trim().min(1).max(200) }).strict(),
  z.object({ op: z.literal('in'), values: z.array(z.string().max(200)).min(1).max(50) }).strict(),
  z.object({ op: z.literal('between'), min: bound.optional(), max: bound.optional() }).strict(),
  z.object({ op: z.literal('empty') }).strict(),
  z.object({ op: z.literal('notEmpty') }).strict(),
]);
export type FieldFilter = z.infer<typeof fieldFilterSchema>;

export const responsesQuerySchema = z
  .object({
    formId: blank(z.string().max(64)),
    q: blank(z.string().trim().max(100)),
    from: blank(z.iso.datetime({ offset: true })),
    to: blank(z.iso.datetime({ offset: true })),
    source: blank(z.string().max(200)),
    campaign: blank(z.string().max(200)),
    website: blank(z.string().max(253)),
    webhook: blank(z.enum(['delivered', 'failed', 'pending', 'none'])),
    status: blank(z.enum(['new', 'contacted', 'interested', 'converted', 'lost'])),
    assignee: blank(z.string().max(64)),
    filters: z
      .record(z.string().regex(FIELD_ID, 'Invalid field id'), fieldFilterSchema)
      .default({})
      .refine((f) => Object.keys(f).length <= 20, 'Too many field filters'),
    sort: z
      .string()
      .regex(/^(createdAt|source|originHost|form|field:[a-z][a-z0-9_]{0,39})$/, 'Invalid sort')
      .default('createdAt'),
    dir: z.enum(['asc', 'desc']).default('desc'),
    page: z.number().int().min(1).max(100_000).default(1),
    pageSize: z
      .number()
      .int()
      .refine((n) => (PAGE_SIZES as readonly number[]).includes(n), 'Page size must be 10, 25, 50 or 100')
      .default(25),
  })
  .strict()
  .superRefine((q, ctx) => {
    if (q.from && q.to && new Date(q.from) > new Date(q.to)) ctx.addIssue({ code: 'custom', path: ['to'], message: '"To" date must be after "From" date' });
  });
export type ResponsesQuery = z.infer<typeof responsesQuerySchema>;

function buildWhere(orgId: string, q: ResponsesQuery, ids?: string[], userId?: string): Prisma.SubmissionWhereInput {
  const createdAt: Prisma.DateTimeFilter = {};
  if (q.from) createdAt.gte = new Date(q.from);
  if (q.to) createdAt.lte = new Date(q.to);
  return {
    form: { orgId }, // tenant isolation: only the active company's responses
    ...(q.formId ? { formId: q.formId } : {}),
    ...(q.from || q.to ? { createdAt } : {}),
    ...(q.source ? { source: q.source } : {}),
    ...(q.campaign ? { utmCampaign: q.campaign } : {}),
    ...(q.website ? { originHost: q.website } : {}),
    ...(q.webhook ? { webhookStatus: q.webhook === 'none' ? null : q.webhook } : {}),
    ...(q.status ? { status: q.status } : {}),
    ...(q.assignee ? { assigneeId: q.assignee === 'none' ? null : q.assignee === 'me' ? (userId ?? '-') : q.assignee } : {}),
    ...(q.q
      ? { OR: [{ data: { contains: q.q } }, { leadName: { contains: q.q } }, { leadEmail: { contains: q.q.toLowerCase() } }] }
      : {}),
    ...(ids ? { id: { in: ids } } : {}),
  };
}

function dbOrder(q: ResponsesQuery): Prisma.SubmissionOrderByWithRelationInput[] {
  const tie: Prisma.SubmissionOrderByWithRelationInput = { createdAt: 'desc' };
  switch (q.sort) {
    case 'source':
      return [{ source: q.dir }, tie];
    case 'originHost':
      return [{ originHost: q.dir }, tie];
    case 'form':
      return [{ form: { name: q.dir } }, tie];
    case 'createdAt':
      return [{ createdAt: q.dir }];
    default:
      return [tie]; // field sorts happen in memory
  }
}

const isEmpty = (v: unknown) => v == null || v === '' || (Array.isArray(v) && v.length === 0);

export function matchesFilter(field: FormField, filter: FieldFilter, value: unknown): boolean {
  switch (filter.op) {
    case 'empty':
      return isEmpty(value);
    case 'notEmpty':
      return !isEmpty(value);
    case 'contains': {
      if (isEmpty(value)) return false;
      const hay = (Array.isArray(value) ? value.join(' ') : String(value)).toLowerCase();
      return hay.includes(filter.value.toLowerCase());
    }
    case 'in':
      if (isEmpty(value)) return false;
      return Array.isArray(value) ? value.some((v) => filter.values.includes(String(v))) : filter.values.includes(String(value));
    case 'between': {
      if (isEmpty(value)) return false;
      if (field.type === 'number') {
        const n = Number(value);
        if (!Number.isFinite(n)) return false;
        if (filter.min !== undefined && filter.min !== '' && n < Number(filter.min)) return false;
        if (filter.max !== undefined && filter.max !== '' && n > Number(filter.max)) return false;
        return true;
      }
      const s = String(value); // dates (YYYY-MM-DD) and text compare lexicographically
      if (filter.min !== undefined && filter.min !== '' && s < String(filter.min)) return false;
      if (filter.max !== undefined && filter.max !== '' && s > String(filter.max)) return false;
      return true;
    }
  }
}

/** Empty values always sort last; numbers numerically; text naturally ("item 2" < "item 10"), case-insensitive. */
function compareValues(a: unknown, b: unknown, dir: 'asc' | 'desc'): number {
  const ea = isEmpty(a);
  const eb = isEmpty(b);
  if (ea || eb) return ea === eb ? 0 : ea ? 1 : -1;
  const m = dir === 'asc' ? 1 : -1;
  if (typeof a === 'number' && typeof b === 'number') return (a - b) * m;
  const sa = Array.isArray(a) ? a.join(', ') : String(a);
  const sb = Array.isArray(b) ? b.join(', ') : String(b);
  return sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' }) * m;
}

export interface ResponseItem {
  id: string;
  formId: string;
  formName: string;
  data: Record<string, unknown>;
  meta: LeadMeta;
  source: string;
  campaign: string | null;
  originHost: string;
  webhookStatus: string | null;
  webhookError: string | null;
  status: string;
  assignee: string | null;
  createdAt: Date;
}

/**
 * Filters/sorts on indexed columns run in the database with real pagination.
 * Filters/sorts on values inside a form's JSON data need the rows in memory: those scan up to SCAN_LIMIT
 * rows of the already-narrowed result and report `truncated` if there were more.
 */
export async function runResponsesQuery(orgId: string, q: ResponsesQuery, opts: { all?: boolean; ids?: string[]; userId?: string } = {}) {
  let fields: FormField[] | null = null;
  if (q.formId) {
    const form = await prisma.form.findFirst({ where: { id: q.formId, orgId }, select: { fields: true } });
    if (!form) throw notFound('Form');
    fields = JSON.parse(form.fields) as FormField[];
  }

  const filterEntries = Object.entries(q.filters);
  const fieldSort = q.sort.startsWith('field:') ? q.sort.slice(6) : null;
  if ((filterEntries.length || fieldSort) && !fields) throw new HttpError(400, 'Choose a form to filter or sort by its fields');
  for (const [id] of filterEntries) if (!fields!.some((f) => f.id === id)) throw new HttpError(400, `Unknown field "${id}"`);
  if (fieldSort && !fields!.some((f) => f.id === fieldSort)) throw new HttpError(400, `Unknown field "${fieldSort}"`);

  const where = buildWhere(orgId, q, opts.ids, opts.userId);
  const inMemory = filterEntries.length > 0 || fieldSort !== null;
  const select = { form: { select: { name: true } }, assignee: { select: { name: true, email: true } } } as const;

  const toItem = (s: Prisma.SubmissionGetPayload<{ include: typeof select }>): ResponseItem => ({
    id: s.id,
    formId: s.formId,
    formName: s.form.name,
    data: JSON.parse(s.data) as Record<string, unknown>,
    meta: JSON.parse(s.meta) as LeadMeta,
    source: s.source ?? 'Direct',
    campaign: s.utmCampaign,
    originHost: s.originHost,
    webhookStatus: s.webhookStatus,
    webhookError: s.webhookError,
    status: s.status,
    assignee: s.assignee ? s.assignee.name || s.assignee.email : null,
    createdAt: s.createdAt,
  });

  if (!inMemory && !opts.all) {
    const [total, rows] = await prisma.$transaction([
      prisma.submission.count({ where }),
      prisma.submission.findMany({ where, include: select, orderBy: dbOrder(q), skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    ]);
    return { items: rows.map(toItem), total, truncated: false, fields };
  }

  const rows = await prisma.submission.findMany({ where, include: select, orderBy: dbOrder(q), take: SCAN_LIMIT + 1 });
  const truncated = rows.length > SCAN_LIMIT;
  let items = rows.slice(0, SCAN_LIMIT).map(toItem);

  if (filterEntries.length) {
    const byId = new Map(fields!.map((f) => [f.id, f]));
    items = items.filter((it) => filterEntries.every(([id, flt]) => matchesFilter(byId.get(id)!, flt, it.data[id])));
  }
  if (fieldSort) {
    // Stable: equal values keep newest-first order from the database.
    items.sort((a, b) => compareValues(a.data[fieldSort], b.data[fieldSort], q.dir));
  }
  const total = items.length;
  if (!opts.all) items = items.slice((q.page - 1) * q.pageSize, q.page * q.pageSize);
  return { items, total, truncated, fields };
}
