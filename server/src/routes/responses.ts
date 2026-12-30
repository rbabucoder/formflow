import type { Submission } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { audit, can, orgIdOf, requireAuth } from '../auth.js';
import { prisma } from '../db.js';
import { safeFileName, toCsv } from '../lib/csv.js';
import { notFound } from '../lib/errors.js';
import type { FormField } from '../lib/fields.js';
import { enqueueSubmissionEvent } from '../lib/webhooks.js';
import { responsesQuerySchema, runResponsesQuery, type ResponseItem } from '../lib/responsesQuery.js';

const idList = z.array(z.string().min(1).max(64)).min(1).max(500);

const exportSchema = z.object({
  query: responsesQuerySchema,
  format: z.enum(['csv', 'json']).default('csv'),
  /** Field ids to include (in order). Omit for all fields. */
  columns: z.array(z.string().max(40)).max(100).optional(),
  /** Export only these rows (still subject to ownership and filters). */
  ids: idList.optional(),
});

type SubWithForm = Submission & { form: { id: string; name: string } };
async function notifyByForm(subs: SubWithForm[], fn: (form: { id: string; name: string }, list: Submission[]) => Promise<unknown>) {
  const groups = new Map<string, SubWithForm[]>();
  for (const s of subs) groups.set(s.formId, [...(groups.get(s.formId) ?? []), s]);
  for (const list of groups.values()) await fn(list[0]!.form, list);
}

const fmtValue = (v: unknown) => (v == null ? '' : Array.isArray(v) ? v.join('; ') : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v));

export const responseRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireAuth);

  app.post('/query', { preHandler: can('responses.view') }, async (req) => {
    const q = responsesQuerySchema.parse(req.body ?? {});
    const res = await runResponsesQuery(orgIdOf(req), q, { userId: req.auth!.user.id });
    return { ...res, page: q.page, pageSize: q.pageSize };
  });

  app.get('/facets', { preHandler: can('responses.view') }, async (req) => {
    const { formId } = z.object({ formId: z.string().max(64).optional() }).parse(req.query);
    const orgId = orgIdOf(req);
    if (formId && !(await prisma.form.findFirst({ where: { id: formId, orgId }, select: { id: true } }))) throw notFound('Form');
    const where = { form: { orgId }, ...(formId ? { formId } : {}) };
    const distinct = async (col: 'source' | 'utmCampaign' | 'originHost') => {
      const rows = (await prisma.submission.groupBy({
        by: [col],
        where: col === 'originHost' ? where : { ...where, [col]: { not: null } },
        _count: { _all: true },
      })) as unknown as Array<{ [k: string]: unknown } & { _count: { _all: number } }>;
      return rows
        .map((r) => ({ value: String(r[col]), count: r._count._all }))
        .sort((a, b) => a.value.localeCompare(b.value, undefined, { sensitivity: 'base' }))
        .slice(0, 200);
    };
    const [sources, campaigns, websites] = await Promise.all([distinct('source'), distinct('utmCampaign'), distinct('originHost')]);
    return { sources, campaigns, websites };
  });

  app.post('/export', { preHandler: can('responses.export'), config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = exportSchema.parse(req.body ?? {});
    const orgId = orgIdOf(req);
    const { items, fields, truncated } = await runResponsesQuery(orgId, body.query, { all: true, ids: body.ids, userId: req.auth!.user.id });

    // Column set: one form → its fields; all forms → union of every involved form's fields (by id, first label wins).
    let cols: FormField[];
    let formName = 'all-forms';
    if (fields) {
      cols = fields;
      const f = await prisma.form.findFirst({ where: { id: body.query.formId!, orgId }, select: { name: true } });
      formName = f?.name ?? 'form';
    } else {
      const formIds = [...new Set(items.map((i) => i.formId))];
      const forms = await prisma.form.findMany({ where: { id: { in: formIds }, orgId }, select: { fields: true } });
      const seen = new Map<string, FormField>();
      for (const f of forms) for (const fld of JSON.parse(f.fields) as FormField[]) if (!seen.has(fld.id)) seen.set(fld.id, fld);
      cols = [...seen.values()];
    }
    if (body.columns) {
      const byId = new Map(cols.map((c) => [c.id, c]));
      cols = body.columns.map((id) => byId.get(id)).filter((c): c is FormField => !!c);
    }

    await audit(req, 'responses.exported', { meta: { form: fields ? formName : 'All forms', rows: items.length, format: body.format } });
    const stamp = new Date().toISOString().slice(0, 10);
    const base = `${safeFileName(formName, 'responses')}-${stamp}`;
    if (truncated) reply.header('X-Export-Truncated', 'true');
    reply.header('X-Export-Count', String(items.length));

    if (body.format === 'json') {
      const out = items.map((i: ResponseItem) => ({
        id: i.id,
        submittedAt: i.createdAt.toISOString(),
        form: i.formName,
        source: i.source,
        campaign: i.campaign,
        website: i.originHost,
        status: i.status,
        assignedTo: i.assignee,
        data: Object.fromEntries(cols.filter((c) => c.id in i.data).map((c) => [c.id, i.data[c.id]])),
        meta: i.meta,
      }));
      return reply
        .type('application/json; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="${base}.json"`)
        .send(JSON.stringify(out, null, 2));
    }

    const multi = !fields;
    const header = ['Submitted at', ...(multi ? ['Form'] : []), 'Source', 'Campaign', 'Website', 'Lead status', 'Assigned to', ...cols.map((c) => c.label), 'Page URL', 'Referrer'];
    const rows = items.map((i) => [
      i.createdAt.toISOString(),
      ...(multi ? [i.formName] : []),
      i.source,
      i.campaign ?? '',
      i.originHost,
      i.status,
      i.assignee ?? '',
      ...cols.map((c) => fmtValue(i.data[c.id])),
      i.meta.pageUrl ?? '',
      i.meta.referrer ?? '',
    ]);
    return reply
      .type('text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${base}.csv"`)
      .send(toCsv([header, ...rows]));
  });

  app.post('/bulk-delete', { preHandler: can('responses.delete') }, async (req) => {
    const { ids } = z.object({ ids: idList }).strict().parse(req.body ?? {});
    const subs = await prisma.submission.findMany({ where: { id: { in: ids }, form: { orgId: orgIdOf(req) } }, include: { form: { select: { id: true, name: true } } } });
    await notifyByForm(subs, (form, list) => enqueueSubmissionEvent('submission.deleted', form, list));
    const { count } = await prisma.submission.deleteMany({ where: { id: { in: subs.map((s) => s.id) } } });
    await audit(req, 'responses.deleted', { meta: { count } });
    return { deleted: count };
  });

  /** Sends selected responses to the form's active webhooks again (submission.created). */
  app.post('/resend-webhook', { preHandler: can('responses.view', 'webhooks.manage'), config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const { ids } = z.object({ ids: idList }).strict().parse(req.body ?? {});
    const subs = await prisma.submission.findMany({ where: { id: { in: ids }, form: { orgId: orgIdOf(req) } }, include: { form: { select: { id: true, name: true } } } });
    let queued = 0;
    await notifyByForm(subs, async (form, list) => {
      queued += await enqueueSubmissionEvent('submission.created', form, list, { manual: true });
    });
    await audit(req, 'responses.webhook_resent', { meta: { count: subs.length, queued } });
    return { queued, responses: subs.length };
  });
};
