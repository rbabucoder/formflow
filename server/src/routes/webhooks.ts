import type { Prisma } from '@prisma/client';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit, can, hasPermission, orgIdOf, requireAuth } from '../auth.js';
import { prisma } from '../db.js';
import { HttpError, notFound } from '../lib/errors.js';
import type { FormField } from '../lib/fields.js';
import { FetchError } from '../lib/safeFetch.js';
import {
  MAX_WEBHOOKS_PER_FORM,
  newWebhookSecret,
  redeliver,
  sendTestPing,
  serializeDelivery,
  serializeWebhook,
  validateWebhookUrl,
  webhookInputSchema,
  type WebhookInput,
} from '../lib/webhooks.js';

const id = z.string().min(1).max(64);
const idParam = z.object({ id });
const blank = <T extends z.ZodType>(s: T) => z.preprocess((v) => (v === '' ? undefined : v), s.optional());

const deliveriesQuery = z.object({
  formId: blank(id),
  webhookId: blank(id),
  submissionId: blank(id),
  status: blank(z.enum(['pending', 'retrying', 'success', 'failed'])),
  event: blank(z.enum(['submission.created', 'submission.deleted', 'ping'])),
  from: blank(z.iso.datetime({ offset: true })),
  to: blank(z.iso.datetime({ offset: true })),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce
    .number()
    .int()
    .refine((n) => [10, 25, 50, 100].includes(n), 'Page size must be 10, 25, 50 or 100')
    .default(25),
});

function checkUrl(url: string): string {
  try {
    return validateWebhookUrl(url);
  } catch (err) {
    throw new HttpError(400, `Webhook URL: ${err instanceof FetchError ? err.message : 'invalid'}`);
  }
}

function checkFieldMap(map: Record<string, string>, fieldsJson: string) {
  const ids = new Set((JSON.parse(fieldsJson) as FormField[]).map((f) => f.id));
  const unknown = Object.keys(map).filter((k) => !ids.has(k));
  if (unknown.length) throw new HttpError(400, `Field mapping refers to unknown fields: ${unknown.join(', ')}`);
}

const toData = (b: WebhookInput) => ({
  name: b.name,
  url: checkUrl(b.url),
  events: JSON.stringify(b.events),
  format: b.format,
  headers: JSON.stringify(b.headers),
  fieldMap: JSON.stringify(b.fieldMap),
  isActive: b.isActive,
});

/** Success/failed/pending counts over the last 7 days, per webhook. */
async function statsFor(webhookIds: string[]) {
  const out = new Map<string, { success: number; failed: number; pending: number }>();
  if (!webhookIds.length) return out;
  const rows = await prisma.webhookDelivery.groupBy({
    by: ['webhookId', 'status'],
    where: { webhookId: { in: webhookIds }, createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) } },
    _count: { _all: true },
  });
  for (const r of rows) {
    const s = out.get(r.webhookId) ?? { success: 0, failed: 0, pending: 0 };
    if (r.status === 'success') s.success += r._count._all;
    else if (r.status === 'failed') s.failed += r._count._all;
    else s.pending += r._count._all;
    out.set(r.webhookId, s);
  }
  return out;
}

/** Signing secrets and custom header values (often CRM API keys) are only shown to people who can manage webhooks. */
function forViewer(req: FastifyRequest, w: ReturnType<typeof serializeWebhook>) {
  if (hasPermission(req, 'webhooks.manage')) return w;
  return { ...w, secret: 'whsec_' + '•'.repeat(12), headers: w.headers.map((h) => ({ name: h.name, value: '••••••' })) };
}

export const webhookRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireAuth);

  async function ownedWebhook(orgId: string, webhookId: string) {
    const wh = await prisma.webhook.findFirst({ where: { id: webhookId, form: { orgId } }, include: { form: { select: { id: true, name: true, fields: true } } } });
    if (!wh) throw notFound('Webhook');
    return wh;
  }

  async function ownedDelivery(orgId: string, deliveryId: string) {
    const d = await prisma.webhookDelivery.findFirst({ where: { id: deliveryId, webhook: { form: { orgId } } }, include: { webhook: { select: { name: true, url: true } } } });
    if (!d) throw notFound('Delivery');
    return d;
  }

  /* ── webhooks ── */

  app.get('/', { preHandler: can('webhooks.view') }, async (req) => {
    const { formId } = z.object({ formId: blank(id) }).parse(req.query);
    const hooks = await prisma.webhook.findMany({
      where: { form: { orgId: orgIdOf(req) }, ...(formId ? { formId } : {}) },
      orderBy: { createdAt: 'asc' },
      include: { form: { select: { name: true } } },
    });
    const stats = await statsFor(hooks.map((h) => h.id));
    return { webhooks: hooks.map((h) => ({ ...forViewer(req, serializeWebhook(h, stats.get(h.id))), formName: h.form.name })) };
  });

  app.post('/', { preHandler: can('webhooks.manage') }, async (req, reply) => {
    const body = webhookInputSchema.extend({ formId: id }).strict().parse(req.body ?? {});
    const form = await prisma.form.findFirst({ where: { id: body.formId, orgId: orgIdOf(req) }, select: { id: true, fields: true, _count: { select: { webhooks: true } } } });
    if (!form) throw notFound('Form');
    if (form._count.webhooks >= MAX_WEBHOOKS_PER_FORM) throw new HttpError(400, `A form can have at most ${MAX_WEBHOOKS_PER_FORM} webhooks`);
    checkFieldMap(body.fieldMap, form.fields);
    const wh = await prisma.webhook.create({ data: { ...toData(body), formId: form.id, secret: newWebhookSecret() } });
    await audit(req, 'webhook.created', { targetType: 'webhook', targetId: wh.id, meta: { url: wh.url } });
    return reply.status(201).send({ webhook: serializeWebhook(wh) });
  });

  app.get('/:id', { preHandler: can('webhooks.view') }, async (req) => {
    const { id: wid } = idParam.parse(req.params);
    const wh = await ownedWebhook(orgIdOf(req), wid);
    const stats = await statsFor([wh.id]);
    return { webhook: { ...forViewer(req, serializeWebhook(wh, stats.get(wh.id))), formName: wh.form.name } };
  });

  app.put('/:id', { preHandler: can('webhooks.manage') }, async (req) => {
    const { id: wid } = idParam.parse(req.params);
    const existing = await ownedWebhook(orgIdOf(req), wid);
    const body = webhookInputSchema.parse(req.body ?? {});
    checkFieldMap(body.fieldMap, existing.form.fields);
    const reactivated = body.isActive && !existing.isActive;
    const wh = await prisma.webhook.update({
      where: { id: wid },
      data: { ...toData(body), ...(reactivated ? { consecutiveFailures: 0, disabledReason: null } : {}), ...(!body.isActive && existing.isActive ? { disabledReason: null } : {}) },
    });
    await audit(req, 'webhook.updated', { targetType: 'webhook', targetId: wid, meta: { url: wh.url, active: wh.isActive } });
    return { webhook: serializeWebhook(wh) };
  });

  app.delete('/:id', { preHandler: can('webhooks.manage') }, async (req, reply) => {
    const { id: wid } = idParam.parse(req.params);
    const existing = await ownedWebhook(orgIdOf(req), wid);
    await prisma.webhook.delete({ where: { id: wid } });
    await audit(req, 'webhook.deleted', { targetType: 'webhook', targetId: wid, meta: { url: existing.url } });
    return reply.status(204).send();
  });

  app.post('/:id/rotate-secret', { preHandler: can('webhooks.manage') }, async (req) => {
    const { id: wid } = idParam.parse(req.params);
    await ownedWebhook(orgIdOf(req), wid);
    const wh = await prisma.webhook.update({ where: { id: wid }, data: { secret: newWebhookSecret() } });
    await audit(req, 'webhook.secret_rotated', { targetType: 'webhook', targetId: wid, meta: { url: wh.url } });
    return { webhook: serializeWebhook(wh) };
  });

  app.post('/:id/test', { preHandler: can('webhooks.manage'), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const { id: wid } = idParam.parse(req.params);
    const wh = await ownedWebhook(orgIdOf(req), wid);
    const d = await sendTestPing(wh, wh.form);
    await audit(req, 'webhook.tested', { targetType: 'webhook', targetId: wid, meta: { url: wh.url, status: d.status } });
    return { delivery: serializeDelivery({ ...d, webhook: wh }, true) };
  });

  /* ── deliveries ── */

  app.get('/deliveries', { preHandler: can('webhooks.view') }, async (req) => {
    const q = deliveriesQuery.parse(req.query);
    const createdAt: Prisma.DateTimeFilter = {};
    if (q.from) createdAt.gte = new Date(q.from);
    if (q.to) createdAt.lte = new Date(q.to);
    const where: Prisma.WebhookDeliveryWhereInput = {
      webhook: { form: { orgId: orgIdOf(req) } },
      ...(q.formId ? { formId: q.formId } : {}),
      ...(q.webhookId ? { webhookId: q.webhookId } : {}),
      ...(q.submissionId ? { submissionId: q.submissionId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.event ? { event: q.event } : {}),
      ...(q.from || q.to ? { createdAt } : {}),
    };
    const [total, rows, counts] = await prisma.$transaction([
      prisma.webhookDelivery.count({ where }),
      prisma.webhookDelivery.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: { webhook: { select: { name: true, url: true } } },
      }),
      prisma.webhookDelivery.groupBy({ by: ['status'], where: { ...where, status: undefined }, _count: { _all: true }, orderBy: { status: 'asc' } }),
    ]);
    const byStatus = Object.fromEntries(counts.map((c) => [c.status, (c._count as { _all: number })._all]));
    return { items: rows.map((d) => serializeDelivery(d)), total, page: q.page, pageSize: q.pageSize, counts: byStatus };
  });

  // The full delivery shows the request body, i.e. the lead's data.
  app.get('/deliveries/:id', { preHandler: can('webhooks.view', 'responses.view') }, async (req) => {
    const { id: did } = idParam.parse(req.params);
    const d = await ownedDelivery(orgIdOf(req), did);
    return { delivery: { ...serializeDelivery(d, true), payload: JSON.parse(d.payload) as unknown } };
  });

  app.post('/deliveries/:id/redeliver', { preHandler: can('webhooks.manage'), config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { id: did } = idParam.parse(req.params);
    const d = await ownedDelivery(orgIdOf(req), did);
    if (d.status === 'pending' || d.status === 'retrying') throw new HttpError(409, 'This delivery is still being retried');
    const copy = await redeliver(d);
    await audit(req, 'webhook.redelivered', { targetType: 'webhook', targetId: d.webhookId, meta: { url: d.webhook.url, delivery: did } });
    return reply.status(202).send({ delivery: serializeDelivery({ ...copy, webhook: d.webhook }) });
  });

  /** Redelivers every failed delivery (not yet redelivered) matching the scope, up to 500. */
  app.post('/deliveries/retry-failed', { preHandler: can('webhooks.manage'), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const body = z.object({ formId: id.optional(), webhookId: id.optional() }).strict().parse(req.body ?? {});
    const failed = await prisma.webhookDelivery.findMany({
      where: {
        webhook: { form: { orgId: orgIdOf(req) }, isActive: true },
        status: 'failed',
        redeliveredAt: null,
        event: { not: 'ping' },
        ...(body.formId ? { formId: body.formId } : {}),
        ...(body.webhookId ? { webhookId: body.webhookId } : {}),
      },
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
    for (const d of failed) await redeliver(d);
    await audit(req, 'webhook.retried_failed', { targetType: body.webhookId ? 'webhook' : undefined, targetId: body.webhookId, meta: { count: failed.length } });
    return { queued: failed.length };
  });
};
