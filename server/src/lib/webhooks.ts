import { createHmac } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { Submission, Webhook, WebhookDelivery } from '@prisma/client';
import { z } from 'zod';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { randomToken } from './crypto.js';
import { flushBackground, runInBackground } from './background.js';
import type { FormField } from './fields.js';
import type { LeadMeta } from './leads.js';
import { mailer } from './notify.js';
import { memberEmailsWith } from './tenancy.js';
import { assertSafeUrl, fetcher, FetchError } from './safeFetch.js';

/* ───────────────────────── constants ───────────────────────── */

export const WEBHOOK_EVENTS = ['submission.created', 'submission.deleted'] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number] | 'ping';
export const MAX_WEBHOOKS_PER_FORM = 5;
/** Total attempts per delivery (first try + retries). */
export const MAX_ATTEMPTS = 6;
/** Wait after failed attempt n (1-based). Tests retry immediately. */
const BACKOFF_MS = config.NODE_ENV === 'test' ? [0, 0, 0, 0, 0] : [30_000, 120_000, 600_000, 3_600_000, 6 * 3_600_000];
/** Deliveries that finally fail in a row before the webhook is switched off. */
export const AUTO_DISABLE_AFTER = 10;
const REQUEST_TIMEOUT_MS = 10_000;
const RESPONSE_LOG_BYTES = 4096;
const LOCK_MS = 2 * 60_000;

export const newWebhookSecret = () => `whsec_${randomToken(24)}`;

/* ───────────────────────── signing & validation ───────────────────────── */

/**
 * Stripe-style signature: header `X-FormFlow-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<body>">`.
 * Receivers recompute the HMAC with their secret and reject old timestamps (replay protection).
 */
export function signWebhook(secret: string, body: string, timestamp: number): string {
  const sig = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${sig}`;
}

/** Throws FetchError with a user-facing message if the URL can't be used as a webhook. */
export function validateWebhookUrl(raw: string): string {
  if (raw.length > 2000) throw new FetchError('URL is too long');
  const url = assertSafeUrl(raw, { allowHttp: config.allowHttpFetch, allowPrivate: config.allowPrivateFetch });
  return url.href;
}

/** Headers we set ourselves or that would break/smuggle the request. */
const RESERVED_HEADERS = /^(host|content-length|content-type|transfer-encoding|connection|keep-alive|upgrade|te|trailer|expect|proxy-.*|x-formflow-.*)$/i;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
const OUT_KEY = /^[A-Za-z0-9_.\-[\]]{1,64}$/;
const FIELD_ID = /^[a-z][a-z0-9_]{0,39}$/;

export const webhookInputSchema = z
  .object({
    name: z.string().trim().max(80, 'Name is too long').default(''),
    url: z.string().trim().min(1, 'Webhook URL is required').max(2000, 'URL is too long'),
    events: z
      .array(z.enum(WEBHOOK_EVENTS, { error: 'Unknown event' }))
      .min(1, 'Choose at least one event')
      .transform((e) => [...new Set(e)]),
    format: z.enum(['json', 'form'], { error: 'Format must be json or form' }).default('json'),
    headers: z
      .array(
        z
          .object({
            name: z.string().trim().regex(HEADER_NAME, 'Invalid header name'),
            value: z
              .string()
              .max(1000, 'Header value is too long')
              .refine((v) => !/[\r\n\0]/.test(v), 'Header value cannot contain line breaks'),
          })
          .strict(),
      )
      .max(10, 'At most 10 custom headers')
      .default([])
      .superRefine((hs, ctx) => {
        const seen = new Set<string>();
        hs.forEach((h, i) => {
          const lower = h.name.toLowerCase();
          if (RESERVED_HEADERS.test(lower)) ctx.addIssue({ code: 'custom', path: [i, 'name'], message: `"${h.name}" is set by FormFlow and cannot be overridden` });
          if (seen.has(lower)) ctx.addIssue({ code: 'custom', path: [i, 'name'], message: `Duplicate header "${h.name}"` });
          seen.add(lower);
        });
      }),
    fieldMap: z
      .record(z.string().regex(FIELD_ID, 'Invalid field id'), z.string().trim().max(64))
      .default({})
      .transform((m) => Object.fromEntries(Object.entries(m).filter(([, v]) => v !== '')))
      .superRefine((m, ctx) => {
        const seen = new Set<string>();
        for (const [k, v] of Object.entries(m)) {
          if (!OUT_KEY.test(v)) ctx.addIssue({ code: 'custom', path: [k], message: `"${v}" can only contain letters, numbers, _ . - [ ]` });
          if (seen.has(v)) ctx.addIssue({ code: 'custom', path: [k], message: `Two fields are mapped to "${v}"` });
          seen.add(v);
        }
      }),
    isActive: z.boolean().default(true),
  })
  .strict();
export type WebhookInput = z.infer<typeof webhookInputSchema>;

/* ───────────────────────── payloads ───────────────────────── */

export interface Envelope {
  event: WebhookEvent;
  createdAt: string;
  form: { id: string; name: string };
  submission: {
    id: string;
    createdAt: string;
    website: string;
    source: string;
    campaign: string | null;
    data: Record<string, unknown>;
    meta: LeadMeta;
  };
}

export function submissionEnvelope(event: WebhookEvent, form: { id: string; name: string }, s: Submission): Envelope {
  return {
    event,
    createdAt: new Date().toISOString(),
    form: { id: form.id, name: form.name },
    submission: {
      id: s.id,
      createdAt: s.createdAt.toISOString(),
      website: s.originHost,
      source: s.source ?? 'Direct',
      campaign: s.utmCampaign,
      data: JSON.parse(s.data) as Record<string, unknown>,
      meta: JSON.parse(s.meta) as LeadMeta,
    },
  };
}

/** Realistic fake answers so receivers can map fields from a test ping. */
export function sampleData(fields: FormField[]): Record<string, unknown> {
  const today = new Date().toISOString().slice(0, 10);
  return Object.fromEntries(
    fields.map((f) => {
      switch (f.type) {
        case 'email':
          return [f.id, 'test@example.com'];
        case 'phone':
          return [f.id, '9876543210'];
        case 'number':
          return [f.id, f.min ?? 42];
        case 'date':
          return [f.id, today];
        case 'select':
        case 'radio':
          return [f.id, f.options?.[0] ?? 'Option'];
        case 'checkbox':
          return [f.id, f.options?.slice(0, 1) ?? []];
        case 'textarea':
          return [f.id, 'This is a test message from FormFlow.'];
        default:
          return [f.id, `Sample ${f.label}`];
      }
    }),
  );
}

const flat = (v: unknown) => (v == null ? '' : Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v));

/** Renders the HTTP body for a delivery. Format and field map are read at send time so edits apply to retries. */
export function renderBody(deliveryId: string, env: Envelope, wh: Pick<Webhook, 'format' | 'fieldMap'>): { body: string; contentType: string } {
  const map = JSON.parse(wh.fieldMap) as Record<string, string>;
  const data = Object.fromEntries(Object.entries(env.submission.data).map(([k, v]) => [map[k] || k, v]));

  if (wh.format === 'form') {
    const p = new URLSearchParams();
    const sys: Record<string, string | null | undefined> = {
      ff_event: env.event,
      ff_delivery_id: deliveryId,
      ff_form_id: env.form.id,
      ff_form_name: env.form.name,
      ff_submission_id: env.submission.id,
      ff_submitted_at: env.submission.createdAt,
      ff_website: env.submission.website,
      ff_source: env.submission.source,
      utm_source: env.submission.meta.utm_source,
      utm_medium: env.submission.meta.utm_medium,
      utm_campaign: env.submission.meta.utm_campaign,
      utm_term: env.submission.meta.utm_term,
      utm_content: env.submission.meta.utm_content,
      page_url: env.submission.meta.pageUrl,
      referrer: env.submission.meta.referrer,
    };
    for (const [k, v] of Object.entries(sys)) if (v) p.set(k, v);
    for (const [k, v] of Object.entries(data)) p.set(k, flat(v)); // form fields win on a name clash
    return { body: p.toString(), contentType: 'application/x-www-form-urlencoded' };
  }

  return {
    body: JSON.stringify({ id: deliveryId, event: env.event, createdAt: env.createdAt, form: env.form, submission: { ...env.submission, data } }),
    contentType: 'application/json',
  };
}

/* ───────────────────────── queueing ───────────────────────── */

const subscribed = (wh: Webhook, event: WebhookEvent) => event === 'ping' || (JSON.parse(wh.events) as string[]).includes(event);

/**
 * Persists one delivery per (active, subscribed webhook × submission) and wakes the worker.
 * Returns how many deliveries were queued.
 */
export async function enqueueSubmissionEvent(
  event: Exclude<WebhookEvent, 'ping'>,
  form: { id: string; name: string },
  submissions: Submission[],
  opts: { webhookIds?: string[]; manual?: boolean } = {},
): Promise<number> {
  if (!submissions.length) return 0;
  const hooks = (await prisma.webhook.findMany({ where: { formId: form.id, isActive: true, ...(opts.webhookIds ? { id: { in: opts.webhookIds } } : {}) } })).filter((w) =>
    subscribed(w, event),
  );
  if (!hooks.length) return 0;

  const now = new Date();
  const rows = submissions.flatMap((s) =>
    hooks.map((wh) => ({
      webhookId: wh.id,
      formId: form.id,
      submissionId: s.id,
      event,
      payload: JSON.stringify(submissionEnvelope(event, form, s)),
      maxAttempts: MAX_ATTEMPTS,
      nextAttemptAt: now,
      manual: opts.manual ?? false,
    })),
  );
  await prisma.webhookDelivery.createMany({ data: rows });
  if (event === 'submission.created') {
    await prisma.submission.updateMany({ where: { id: { in: submissions.map((s) => s.id) } }, data: { webhookStatus: 'pending', webhookError: null } });
  }
  kickWorker();
  return rows.length;
}

/** Re-sends a delivery's stored event as a new delivery (keeps the original for history). */
export async function redeliver(original: WebhookDelivery): Promise<WebhookDelivery> {
  const copy = await prisma.webhookDelivery.create({
    data: {
      webhookId: original.webhookId,
      formId: original.formId,
      submissionId: original.submissionId,
      event: original.event,
      payload: original.payload,
      maxAttempts: original.event === 'ping' ? 1 : MAX_ATTEMPTS,
      nextAttemptAt: new Date(),
      manual: true,
      redeliveryOf: original.id,
    },
  });
  await prisma.webhookDelivery.update({ where: { id: original.id }, data: { redeliveredAt: new Date() } });
  if (copy.submissionId && copy.event === 'submission.created') await refreshSubmissionStatus(copy.submissionId);
  kickWorker();
  return copy;
}

/** Sends a sample event right away (bypasses the queue) and returns the finished delivery. */
export async function sendTestPing(wh: Webhook, form: { id: string; name: string; fields: string }): Promise<WebhookDelivery> {
  const env: Envelope = {
    event: 'ping',
    createdAt: new Date().toISOString(),
    form: { id: form.id, name: form.name },
    submission: {
      id: 'test_submission',
      createdAt: new Date().toISOString(),
      website: 'example.com',
      source: 'google / cpc',
      campaign: 'test-campaign',
      data: sampleData(JSON.parse(form.fields) as FormField[]),
      meta: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'test-campaign', pageUrl: 'https://example.com/apply' },
    },
  };
  const d = await prisma.webhookDelivery.create({
    data: { webhookId: wh.id, formId: form.id, event: 'ping', payload: JSON.stringify(env), maxAttempts: 1, manual: true, lockedUntil: new Date(Date.now() + LOCK_MS) },
  });
  await attemptDelivery(d.id, { force: true });
  return prisma.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } });
}

/* ───────────────────────── sending ───────────────────────── */

interface AttemptLog {
  at: string;
  status?: number;
  error?: string;
  durationMs: number;
}

function retryAfterMs(header: string | string[] | undefined): number | null {
  const v = Array.isArray(header) ? header[0] : header;
  if (!v) return null;
  const secs = Number(v);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

function nextDelay(attempt: number, retryAfter: number | null): number {
  const base = BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)] ?? 0;
  if (config.NODE_ENV === 'test') return base;
  return Math.min(Math.max(base, retryAfter ?? 0), 3_600_000);
}

/** Performs one HTTP attempt for a claimed delivery and records the outcome. */
export async function attemptDelivery(id: string, opts: { force?: boolean } = {}): Promise<void> {
  const d = await prisma.webhookDelivery.findUnique({
    where: { id },
    include: { webhook: { include: { form: { select: { id: true, name: true, orgId: true } } } } },
  });
  if (!d || d.status === 'success' || d.status === 'failed') return;
  const wh = d.webhook;
  const now = new Date();

  if (!wh.isActive && !opts.force) {
    await finish(d, { status: 'failed', error: 'Webhook is disabled', attemptLog: d.attemptLog });
    return;
  }

  const env = JSON.parse(d.payload) as Envelope;
  const { body, contentType } = renderBody(d.id, env, wh);
  const custom = JSON.parse(wh.headers) as { name: string; value: string }[];
  const attemptNo = d.attempts + 1;
  const ours: Record<string, string> = {
    'Content-Type': contentType,
    'User-Agent': 'FormFlow-Webhooks/1.0',
    'X-FormFlow-Event': d.event,
    'X-FormFlow-Delivery': d.id,
    'X-FormFlow-Attempt': String(attemptNo),
    'X-FormFlow-Signature': signWebhook(wh.secret, body, Math.floor(now.getTime() / 1000)),
  };
  const headers = { ...Object.fromEntries(custom.map((h) => [h.name, h.value])), ...ours };
  const loggedHeaders = { ...Object.fromEntries(custom.map((h) => [h.name, h.value.length > 4 ? `${h.value.slice(0, 4)}••••` : '••••'])), ...ours };

  const started = Date.now();
  let status: number | undefined;
  let responseBody: string | null = null;
  let error: string | null = null;
  let retryAfter: number | null = null;
  try {
    const res = await fetcher.request({
      url: wh.url,
      method: 'POST',
      body,
      headers,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: RESPONSE_LOG_BYTES,
      allowHttp: config.allowHttpFetch,
      allowPrivate: config.allowPrivateFetch,
    });
    status = res.status;
    responseBody = res.body.slice(0, RESPONSE_LOG_BYTES);
    if (status < 200 || status >= 300) {
      error = `Endpoint responded with HTTP ${status}`;
      if (status === 429 || status === 503) retryAfter = retryAfterMs(res.headers['retry-after']);
    }
  } catch (err) {
    error = err instanceof Error ? err.message : 'Request failed';
  }
  const durationMs = Date.now() - started;

  const log = [...(JSON.parse(d.attemptLog) as AttemptLog[]), { at: now.toISOString(), status, error: error ?? undefined, durationMs }].slice(-MAX_ATTEMPTS * 2);
  const common = {
    attempts: attemptNo,
    responseStatus: status ?? null,
    responseBody,
    error,
    durationMs,
    requestHeaders: JSON.stringify(loggedHeaders),
    requestBody: body.slice(0, 64 * 1024),
    attemptLog: JSON.stringify(log),
  };

  if (!error) {
    await finish(d, { ...common, status: 'success' });
    return;
  }
  const gone = status === 410;
  if (gone || attemptNo >= d.maxAttempts) {
    await finish(d, { ...common, status: 'failed', error: gone ? 'Endpoint responded with 410 Gone: the receiver asked to stop sending' : error }, gone);
    return;
  }
  await prisma.webhookDelivery.update({
    where: { id: d.id },
    data: { ...common, status: 'retrying', nextAttemptAt: new Date(Date.now() + nextDelay(attemptNo, retryAfter)), lockedUntil: null },
  });
  if (d.submissionId && d.event === 'submission.created') await refreshSubmissionStatus(d.submissionId);
}

type DeliveryWithHook = WebhookDelivery & { webhook: Webhook & { form: { id: string; name: string; orgId: string } } };

async function finish(d: DeliveryWithHook, data: Partial<WebhookDelivery> & { status: 'success' | 'failed' }, gone = false): Promise<void> {
  const now = new Date();
  await prisma.webhookDelivery.update({ where: { id: d.id }, data: { ...data, completedAt: now, nextAttemptAt: null, lockedUntil: null } });

  const wh = d.webhook;
  if (data.status === 'success') {
    await prisma.webhook.update({ where: { id: wh.id }, data: { consecutiveFailures: 0, lastDeliveryAt: now, lastSuccessAt: now } });
  } else if (d.event !== 'ping' && data.error !== 'Webhook is disabled') {
    // Test pings never count towards auto-disable.
    const updated = await prisma.webhook.update({ where: { id: wh.id }, data: { consecutiveFailures: { increment: 1 }, lastDeliveryAt: now } });
    if (updated.isActive && (gone || updated.consecutiveFailures >= AUTO_DISABLE_AFTER)) {
      const reason = gone ? 'The endpoint responded 410 Gone.' : `${updated.consecutiveFailures} deliveries in a row failed.`;
      await disableWebhook(updated, wh.form, reason);
    }
  }
  if (d.submissionId && d.event === 'submission.created') await refreshSubmissionStatus(d.submissionId);
}

async function disableWebhook(wh: Webhook, form: { id: string; name: string; orgId: string }, reason: string) {
  await prisma.webhook.update({ where: { id: wh.id }, data: { isActive: false, disabledReason: `Automatically disabled: ${reason}` } });
  const link = `${config.dashboardUrl}/webhooks?webhook=${encodeURIComponent(wh.id)}&status=failed`;
  const text = [
    `Your webhook for "${form.name}" was disabled.`,
    '',
    `URL: ${wh.url}`,
    `Reason: ${reason}`,
    '',
    'New responses are not being sent to it. Fix the endpoint, turn the webhook back on, then use "Retry all failed" to resend what was missed.',
    '',
    `Delivery log: ${link}`,
  ].join('\n');
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
  // Everyone in the company who can fix it hears about it.
  const to = await memberEmailsWith(form.orgId, 'webhooks.manage');
  if (!to.length) return;
  await mailer
    .send({
      to,
      subject: `Webhook disabled: ${form.name}`.replace(/[\r\n]+/g, ' ').slice(0, 200),
      text,
      html: `<p>Your webhook for <strong>${esc(form.name)}</strong> was disabled.</p><p>URL: ${esc(wh.url)}<br>Reason: ${esc(reason)}</p><p>New responses are not being sent to it. Fix the endpoint, turn the webhook back on, then use “Retry all failed”.</p><p><a href="${esc(link)}">Open delivery log</a></p>`,
    })
    .catch(() => undefined);
}

/** Recomputes a submission's summary status from the latest submission.created delivery per webhook. */
export async function refreshSubmissionStatus(submissionId: string): Promise<void> {
  const ds = await prisma.webhookDelivery.findMany({
    where: { submissionId, event: 'submission.created' },
    orderBy: { createdAt: 'desc' },
    select: { webhookId: true, status: true, error: true },
  });
  const latest = new Map<string, { status: string; error: string | null }>();
  for (const d of ds) if (!latest.has(d.webhookId)) latest.set(d.webhookId, d);
  const list = [...latest.values()];
  let webhookStatus: string | null = null;
  let webhookError: string | null = null;
  if (list.some((d) => d.status === 'pending' || d.status === 'retrying')) webhookStatus = 'pending';
  else if (list.some((d) => d.status === 'failed')) {
    webhookStatus = 'failed';
    webhookError = list.find((d) => d.status === 'failed')?.error?.slice(0, 500) ?? null;
  } else if (list.length) webhookStatus = 'delivered';
  await prisma.submission.updateMany({ where: { id: submissionId }, data: { webhookStatus, webhookError } });
}

/* ───────────────────────── worker ───────────────────────── */

/** Claims and sends due deliveries (up to `limit`, 5 at a time). Returns how many were attempted. */
export async function processDueDeliveries(limit = 50): Promise<number> {
  const now = new Date();
  const dueWhere = {
    status: { in: ['pending', 'retrying'] },
    nextAttemptAt: { lte: now },
    OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
  };
  const due = await prisma.webhookDelivery.findMany({ where: dueWhere, orderBy: { nextAttemptAt: 'asc' }, take: limit, select: { id: true } });
  let attempted = 0;
  const queue = [...due];
  const workers = Array.from({ length: Math.min(5, queue.length) }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      // Conditional update = atomic claim: only one worker (or server instance) wins.
      const claim = await prisma.webhookDelivery.updateMany({ where: { id: next.id, ...dueWhere }, data: { lockedUntil: new Date(Date.now() + LOCK_MS) } });
      if (claim.count !== 1) continue;
      attempted++;
      await attemptDelivery(next.id).catch(async () => {
        await prisma.webhookDelivery.updateMany({ where: { id: next.id }, data: { lockedUntil: null } }); // retry on next tick
      });
    }
  });
  await Promise.all(workers);
  return attempted;
}

let running = false;
let again = false;
function kickWorker() {
  if (running) {
    again = true;
    return;
  }
  running = true;
  runInBackground(async () => {
    try {
      do {
        again = false;
        while ((await processDueDeliveries()) > 0) {
          /* drain */
        }
      } while (again);
    } finally {
      running = false;
    }
  });
}

export async function pruneDeliveryLogs(): Promise<number> {
  const cutoff = new Date(Date.now() - config.WEBHOOK_LOG_DAYS * 86_400_000);
  const { count } = await prisma.webhookDelivery.deleteMany({ where: { completedAt: { lt: cutoff } } });
  return count;
}

/** Polls for due retries every 5 s (survives restarts: the queue is the database) and prunes old logs hourly. */
export function startWebhookWorker(log: FastifyBaseLogger): () => void {
  const tick = setInterval(() => kickWorker(), 5_000);
  const prune = setInterval(() => {
    pruneDeliveryLogs()
      .then((n) => n && log.info(`Pruned ${n} old webhook deliveries`))
      .catch((err) => log.error(err));
  }, 3_600_000);
  tick.unref();
  prune.unref();
  kickWorker();
  return () => {
    clearInterval(tick);
    clearInterval(prune);
  };
}

/** Test helper: run the queue until nothing is due and background work is idle. */
export async function flushWebhooks(): Promise<void> {
  for (let i = 0; i < 50; i++) {
    await flushBackground();
    const n = await processDueDeliveries();
    await flushBackground();
    if (n === 0) return;
  }
}

/* ───────────────────────── serialization ───────────────────────── */

export function serializeWebhook(w: Webhook, stats?: { success: number; failed: number; pending: number }) {
  return {
    id: w.id,
    formId: w.formId,
    name: w.name,
    url: w.url,
    secret: w.secret,
    events: JSON.parse(w.events) as string[],
    format: w.format as 'json' | 'form',
    headers: JSON.parse(w.headers) as { name: string; value: string }[],
    fieldMap: JSON.parse(w.fieldMap) as Record<string, string>,
    isActive: w.isActive,
    disabledReason: w.disabledReason,
    consecutiveFailures: w.consecutiveFailures,
    lastDeliveryAt: w.lastDeliveryAt,
    lastSuccessAt: w.lastSuccessAt,
    createdAt: w.createdAt,
    stats: stats ?? { success: 0, failed: 0, pending: 0 },
  };
}

export function serializeDelivery(d: WebhookDelivery & { webhook?: { name: string; url: string } }, full = false) {
  return {
    id: d.id,
    webhookId: d.webhookId,
    webhookName: d.webhook?.name ?? '',
    webhookUrl: d.webhook?.url ?? '',
    formId: d.formId,
    submissionId: d.submissionId,
    event: d.event,
    status: d.status,
    attempts: d.attempts,
    maxAttempts: d.maxAttempts,
    nextAttemptAt: d.nextAttemptAt,
    responseStatus: d.responseStatus,
    error: d.error,
    durationMs: d.durationMs,
    manual: d.manual,
    redeliveryOf: d.redeliveryOf,
    redeliveredAt: d.redeliveredAt,
    createdAt: d.createdAt,
    completedAt: d.completedAt,
    ...(full
      ? {
          requestHeaders: d.requestHeaders ? (JSON.parse(d.requestHeaders) as Record<string, string>) : null,
          requestBody: d.requestBody,
          responseBody: d.responseBody,
          attemptLog: JSON.parse(d.attemptLog) as AttemptLog[],
        }
      : {}),
  };
}
