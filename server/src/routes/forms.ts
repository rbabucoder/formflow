import type { Form } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { audit, authContext, can, orgIdOf, requireAuth } from '../auth.js';
import { csvCell } from '../lib/csv.js';
import { prisma } from '../db.js';
import { randomToken } from '../lib/crypto.js';
import { normalizeHostname } from '../lib/domains.js';
import { HttpError, notFound } from '../lib/errors.js';
import { DEFAULT_FIELDS, fieldsSchema, PATTERNS, type FormField } from '../lib/fields.js';
import { DEDUPE_TYPES, formAvailability, sourceLabel, type LeadMeta } from '../lib/leads.js';
import { CAPTCHA_STYLES } from '../lib/captcha.js';
import { flushStats } from '../lib/stats.js';
import { enqueueSubmissionEvent, newWebhookSecret } from '../lib/webhooks.js';

const formBody = z
  .object({
    name: z.string().trim().min(1, 'Form name is required').max(120),
    fields: fieldsSchema,
    submitLabel: z.string().trim().min(1, 'Button label is required').max(40),
    successMessage: z.string().trim().min(1, 'Success message is required').max(500),
    isActive: z.boolean(),
    // Optional so older clients can omit them; omitted = keep the current value.
    allowedHosts: z.array(z.string().max(300)).max(20).optional(),
    opensAt: z.iso.datetime({ offset: true }).nullable().optional(),
    closesAt: z.iso.datetime({ offset: true }).nullable().optional(),
    maxSubmissions: z.number().int().min(1, 'Response limit must be at least 1').max(1_000_000).nullable().optional(),
    closedMessage: z.string().trim().min(1, 'Closed message is required').max(300).optional(),
    dedupeFields: z.array(z.string().max(40)).max(5).optional(),
    notifyEmails: z
      .array(z.string().trim().toLowerCase().pipe(z.email('Notification emails must be valid email addresses')))
      .max(5, 'At most 5 notification emails')
      .optional(),
    captcha: z.boolean().optional(),
    captchaStyle: z.enum(CAPTCHA_STYLES).optional(),
    captchaLabel: z.string().trim().min(1, 'Tick box text is required').max(60, 'Keep the tick box text under 60 characters').optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.opensAt && b.closesAt && new Date(b.closesAt) <= new Date(b.opensAt)) {
      ctx.addIssue({ code: 'custom', path: ['closesAt'], message: 'Closing time must be after opening time' });
    }
    if (b.dedupeFields) {
      for (const id of b.dedupeFields) {
        const f = b.fields.find((x) => x.id === id);
        if (!f || !DEDUPE_TYPES.has(f.type)) {
          ctx.addIssue({ code: 'custom', path: ['dedupeFields'], message: `Duplicate check needs an email, phone or short-text field ("${id}")` });
        }
      }
    }
  });

const createBody = z
  .object({ name: z.string().trim().min(1).max(120).optional(), fields: fieldsSchema.optional() })
  .strict();

const idParam = z.object({ id: z.string().min(1).max(64) });
const submissionParam = idParam.extend({ sid: z.string().min(1).max(64) });
const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  q: z.string().trim().max(100).optional(),
});

export function serializeForm(f: Form & { _count?: { submissions: number; webhooks?: number } }) {
  return {
    id: f.id,
    name: f.name,
    publicKey: f.publicKey,
    fields: JSON.parse(f.fields) as FormField[],
    submitLabel: f.submitLabel,
    successMessage: f.successMessage,
    isActive: f.isActive,
    allowedHosts: JSON.parse(f.allowedHosts) as string[],
    viewCount: f.viewCount,
    opensAt: f.opensAt,
    closesAt: f.closesAt,
    maxSubmissions: f.maxSubmissions,
    closedMessage: f.closedMessage,
    dedupeFields: JSON.parse(f.dedupeFields) as string[],
    notifyEmails: JSON.parse(f.notifyEmails) as string[],
    captcha: f.captcha,
    captchaStyle: f.captchaStyle,
    captchaLabel: f.captchaLabel,
    availability: f._count ? formAvailability(f, f._count.submissions) : undefined,
    createdAt: f.createdAt,
    updatedAt: f.updatedAt,
    submissionCount: f._count?.submissions,
    /** Active webhooks */
    webhookCount: f._count?.webhooks ?? 0,
  };
}

const withCount = { _count: { select: { submissions: true, webhooks: { where: { isActive: true } } } } } as const;

export const formRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireAuth);
  // Form view counts are buffered in memory for a few seconds; show current numbers.
  app.addHook('preHandler', async (req) => {
    if (req.method === 'GET') await flushStats();
  });

  /** Tenant isolation: every lookup is scoped to the active company. */
  async function findOwnedForm(orgId: string, id: string) {
    const form = await prisma.form.findFirst({ where: { id, orgId }, include: withCount });
    if (!form) throw notFound('Form');
    return form;
  }

  /** Allowed hosts must be domains the company has added (verification is checked live on each request). */
  async function validateAllowedHosts(orgId: string, hosts: string[]): Promise<string[]> {
    const normalized = [...new Set(hosts.map((h) => normalizeHostname(h)))];
    if (normalized.some((h) => h === null)) throw new HttpError(400, 'Allowed domains contain an invalid hostname');
    const owned = await prisma.domain.findMany({ where: { orgId, hostname: { in: normalized as string[] } }, select: { hostname: true } });
    const ownedSet = new Set(owned.map((d) => d.hostname));
    const missing = (normalized as string[]).filter((h) => !ownedSet.has(h));
    if (missing.length) throw new HttpError(400, `Add and verify these domains first: ${missing.join(', ')}`);
    return normalized as string[];
  }

  /** Metadata the editor needs (validation presets), so the UI never hard-codes server rules. */
  app.get('/meta', { preHandler: can('forms.view') }, async () => ({
    patterns: Object.entries(PATTERNS).map(([key, p]) => ({ key, label: p.label, message: p.message })),
  }));

  app.get('/', { preHandler: can('forms.view') }, async (req) => {
    const forms = await prisma.form.findMany({
      where: { orgId: orgIdOf(req) },
      orderBy: { updatedAt: 'desc' },
      include: withCount,
    });
    return { forms: forms.map(serializeForm) };
  });

  app.post('/', { preHandler: can('forms.manage') }, async (req, reply) => {
    const body = createBody.parse(req.body ?? {});
    const form = await prisma.form.create({
      data: {
        orgId: orgIdOf(req),
        createdById: authContext(req).user.id,
        publicKey: randomToken(12),
        name: body.name ?? 'Untitled form',
        fields: JSON.stringify(body.fields ?? DEFAULT_FIELDS),
      },
      include: withCount,
    });
    await audit(req, 'form.created', { targetType: 'form', targetId: form.id, meta: { name: form.name } });
    return reply.status(201).send({ form: serializeForm(form) });
  });

  app.get('/:id', { preHandler: can('forms.view') }, async (req) => {
    const { id } = idParam.parse(req.params);
    const form = await findOwnedForm(orgIdOf(req), id);
    return { form: serializeForm(form) };
  });

  app.put('/:id', { preHandler: can('forms.manage') }, async (req) => {
    const orgId = orgIdOf(req);
    const { id } = idParam.parse(req.params);
    const body = formBody.parse(req.body);
    const existing = await findOwnedForm(orgId, id);
    const allowedHosts = body.allowedHosts === undefined ? undefined : await validateAllowedHosts(orgId, body.allowedHosts);
    // Keep duplicate checks only for fields that still exist with a supported type.
    const fieldOk = (fid: string) => body.fields.some((f) => f.id === fid && DEDUPE_TYPES.has(f.type));
    const dedupeFields = [...new Set(body.dedupeFields ?? (JSON.parse(existing.dedupeFields) as string[]))].filter(fieldOk);
    const notifyEmails = body.notifyEmails === undefined ? undefined : [...new Set(body.notifyEmails)];

    const form = await prisma.form.update({
      where: { id },
      data: {
        name: body.name,
        submitLabel: body.submitLabel,
        successMessage: body.successMessage,
        isActive: body.isActive,
        fields: JSON.stringify(body.fields),
        allowedHosts: allowedHosts === undefined ? undefined : JSON.stringify(allowedHosts),
        opensAt: body.opensAt === undefined ? undefined : body.opensAt && new Date(body.opensAt),
        closesAt: body.closesAt === undefined ? undefined : body.closesAt && new Date(body.closesAt),
        maxSubmissions: body.maxSubmissions,
        closedMessage: body.closedMessage,
        dedupeFields: JSON.stringify(dedupeFields),
        notifyEmails: notifyEmails && JSON.stringify(notifyEmails),
        captcha: body.captcha,
        captchaStyle: body.captchaStyle,
        captchaLabel: body.captchaLabel,
      },
      include: withCount,
    });
    const action = existing.isActive === form.isActive ? 'form.updated' : form.isActive ? 'form.published' : 'form.unpublished';
    await audit(req, action, {
      targetType: 'form',
      targetId: id,
      meta: { name: form.name, ...(existing.captcha !== form.captcha ? { captcha: form.captcha ? 'on' : 'off' } : {}),
        ...(existing.captchaStyle !== form.captchaStyle ? { captchaStyle: form.captchaStyle } : {}) },
    });
    return { form: serializeForm(form) };
  });

  app.post('/:id/duplicate', { preHandler: can('forms.manage') }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const src = await findOwnedForm(orgIdOf(req), id);
    const form = await prisma.form.create({
      data: {
        orgId: src.orgId,
        createdById: authContext(req).user.id,
        publicKey: randomToken(12),
        name: `${src.name} (copy)`.slice(0, 120),
        fields: src.fields,
        submitLabel: src.submitLabel,
        successMessage: src.successMessage,
        allowedHosts: src.allowedHosts,
        isActive: false, // copies start paused so they don't go live by accident
        opensAt: src.opensAt,
        closesAt: src.closesAt,
        maxSubmissions: src.maxSubmissions,
        closedMessage: src.closedMessage,
        dedupeFields: src.dedupeFields,
        notifyEmails: src.notifyEmails,
        captcha: src.captcha,
        captchaStyle: src.captchaStyle,
        captchaLabel: src.captchaLabel,
      },
      include: withCount,
    });
    // Copy webhooks too, switched off with fresh secrets, like the paused form itself.
    const hooks = await prisma.webhook.findMany({ where: { formId: src.id } });
    if (hooks.length) {
      await prisma.webhook.createMany({
        data: hooks.map((h) => ({ formId: form.id, name: h.name, url: h.url, secret: newWebhookSecret(), events: h.events, format: h.format, headers: h.headers, fieldMap: h.fieldMap, isActive: false })),
      });
    }
    await audit(req, 'form.duplicated', { targetType: 'form', targetId: form.id, meta: { name: form.name, from: src.name } });
    return reply.status(201).send({ form: serializeForm(form) });
  });

  app.delete('/:id', { preHandler: can('forms.delete') }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const form = await findOwnedForm(orgIdOf(req), id);
    await prisma.form.delete({ where: { id } });
    await audit(req, 'form.deleted', { targetType: 'form', targetId: id, meta: { name: form.name, responses: form._count.submissions } });
    return reply.status(204).send();
  });

  app.get('/:id/submissions', { preHandler: can('responses.view') }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { page, pageSize, q } = listQuery.parse(req.query);
    await findOwnedForm(orgIdOf(req), id);
    const where = { formId: id, ...(q ? { data: { contains: q } } : {}) };
    const [total, rows] = await prisma.$transaction([
      prisma.submission.count({ where }),
      prisma.submission.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
    ]);
    return {
      items: rows.map((s) => ({
        id: s.id,
        data: JSON.parse(s.data) as Record<string, unknown>,
        originHost: s.originHost,
        webhookStatus: s.webhookStatus,
        meta: JSON.parse(s.meta) as LeadMeta,
        source: sourceLabel(JSON.parse(s.meta) as LeadMeta),
        webhookError: s.webhookError,
        createdAt: s.createdAt,
      })),
      total,
      page,
      pageSize,
    };
  });

  app.delete('/:id/submissions/:sid', { preHandler: can('responses.delete') }, async (req, reply) => {
    const { id, sid } = submissionParam.parse(req.params);
    const form = await findOwnedForm(orgIdOf(req), id);
    const sub = await prisma.submission.findFirst({ where: { id: sid, formId: id } });
    if (!sub) throw notFound('Response');
    await enqueueSubmissionEvent('submission.deleted', form, [sub]);
    await prisma.submission.deleteMany({ where: { id: sid, formId: id } });
    await audit(req, 'response.deleted', { targetType: 'response', targetId: sid, meta: { form: form.name } });
    return reply.status(204).send();
  });

  app.get('/:id/submissions.csv', { preHandler: can('responses.export') }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const form = await findOwnedForm(orgIdOf(req), id);
    const fields = JSON.parse(form.fields) as FormField[];
    const rows = await prisma.submission.findMany({ where: { formId: id }, orderBy: { createdAt: 'desc' }, take: 50_000 });
    const lines = [
      ['Submitted at', 'Website', ...fields.map((f) => f.label), 'Source', 'UTM source', 'UTM medium', 'UTM campaign', 'Page URL', 'Referrer'].map(csvCell).join(','),
      ...rows.map((s) => {
        const data = JSON.parse(s.data) as Record<string, unknown>;
        const m = JSON.parse(s.meta) as LeadMeta;
        return [
          s.createdAt.toISOString(),
          s.originHost,
          ...fields.map((f) => data[f.id]),
          sourceLabel(m),
          m.utm_source,
          m.utm_medium,
          m.utm_campaign,
          m.pageUrl,
          m.referrer,
        ]
          .map(csvCell)
          .join(',');
      }),
    ];
    await audit(req, 'responses.exported', { targetType: 'form', targetId: id, meta: { form: form.name, rows: rows.length } });
    const fileName = form.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'form';
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${fileName}-submissions.csv"`)
      .send('﻿' + lines.join('\r\n'));
  });
};
