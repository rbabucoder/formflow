import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { prisma } from '../src/db.js';
import { migrateLegacyWebhooks } from '../src/lib/backfill.js';
import { mailer, type MailMessage } from '../src/lib/notify.js';
import { fetcher, FetchError, type SafeRequest, type SafeResponse } from '../src/lib/safeFetch.js';
import { AUTO_DISABLE_AFTER, flushWebhooks, processDueDeliveries, pruneDeliveryLogs, renderBody } from '../src/lib/webhooks.js';

const run = Date.now().toString(36);
const ORIGIN = { origin: 'http://localhost:5173' };
const HOOK = 'https://crm.example.net/hook';
let app: FastifyInstance;
let cookie = '';
let otherCookie = '';
const mails: MailMessage[] = [];
let received: SafeRequest[] = [];

type Handler = (req: SafeRequest, n: number) => Partial<SafeResponse> | 'network';
function mock(handler: Handler) {
  received = [];
  fetcher.request = async (req) => {
    received.push(req);
    const r = handler(req, received.length);
    if (r === 'network') throw new FetchError('Connection refused');
    return { url: req.url, status: 200, body: 'ok', headers: {}, ...r };
  };
}

async function register(name: string) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { name, email: `${name}-${run}@example.com`, password: 'supersecret1' } });
  const raw = res.headers['set-cookie'];
  return String(Array.isArray(raw) ? raw[0] : raw).split(';')[0]!;
}

before(async () => {
  mailer.send = async (m) => {
    mails.push(m);
  };
  app = await buildApp();
  await app.ready();
  cookie = await register('hooks');
  otherCookie = await register('hooks-other');
});
after(async () => {
  await flushWebhooks();
  await app.close();
});
beforeEach(() => mock(() => ({ status: 200 })));

const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, c = cookie) => app.inject({ method, url, payload, headers: { cookie: c } });

const FIELDS = [
  { id: 'full_name', label: 'Full name', type: 'text', required: true },
  { id: 'email', label: 'Email', type: 'email', required: true },
  { id: 'course', label: 'Course', type: 'select', required: true, options: ['MBA', 'BBA'] },
  { id: 'extras', label: 'Extras', type: 'checkbox', required: false, options: ['Hostel', 'Bus'] },
];

async function makeForm(name: string) {
  const created = (await call('POST', '/api/forms', {})).json().form;
  const res = await call('PUT', `/api/forms/${created.id}`, { name, submitLabel: 'Send', successMessage: 'Thanks', isActive: true, fields: FIELDS });
  assert.equal(res.statusCode, 200, res.body);
  return { id: created.id as string, key: created.publicKey as string };
}

async function makeHook(formId: string, extra: object = {}) {
  const res = await call('POST', '/api/webhooks', { formId, url: HOOK, events: ['submission.created'], ...extra });
  assert.equal(res.statusCode, 201, res.body);
  return res.json().webhook as { id: string; secret: string; isActive: boolean };
}

let counter = 0;
async function submit(key: string, extra: object = {}) {
  counter++;
  // Each lead from its own IP so the public per-IP rate limit (20/min) doesn't trip.
  const remoteAddress = `10.9.${Math.floor(counter / 250)}.${counter % 250}`;
  const token = (await app.inject({ method: 'GET', url: `/api/public/forms/${key}`, headers: ORIGIN, remoteAddress })).json().token;
  const res = await app.inject({
    method: 'POST',
    remoteAddress,
    url: `/api/public/forms/${key}/submissions`,
    headers: ORIGIN,
    payload: { full_name: `Lead ${counter}`, email: `lead${counter}-${run}@mail.com`, course: 'MBA', _t: token, ...extra },
  });
  assert.equal(res.statusCode, 201, res.body);
}

const deliveries = (query: string) => call('GET', `/api/webhooks/deliveries?${query}`).then((r) => r.json());

describe('webhook settings validation', () => {
  test('rejects bad input', async () => {
    const f = await makeForm('Validation');
    const bad = async (body: object, re: RegExp) => {
      const res = await call('POST', '/api/webhooks', { formId: f.id, url: HOOK, events: ['submission.created'], ...body });
      assert.equal(res.statusCode, 400, JSON.stringify(body));
      assert.match(res.body, re);
    };
    await bad({ events: [] }, /at least one event/);
    await bad({ events: ['submission.updated'] }, /Unknown event/);
    await bad({ url: 'https://10.0.0.5/x' }, /Private/);
    await bad({ format: 'xml' }, /json or form/);
    await bad({ headers: [{ name: 'Host', value: 'x' }] }, /cannot be overridden/);
    await bad({ headers: [{ name: 'X-FormFlow-Signature', value: 'x' }] }, /cannot be overridden/);
    await bad({ headers: [{ name: 'X-Key', value: 'a\r\nInjected: 1' }] }, /line breaks/);
    await bad({ headers: [{ name: 'Bad Name', value: 'x' }] }, /Invalid header name/);
    await bad({ headers: [{ name: 'X-A', value: '1' }, { name: 'x-a', value: '2' }] }, /Duplicate header/);
    await bad({ fieldMap: { nope: 'x' } }, /unknown fields: nope/);
    await bad({ fieldMap: { full_name: 'name', email: 'name' } }, /Two fields/);
    await bad({ fieldMap: { full_name: 'has space' } }, /can only contain/);
    await bad({ secret: 'mine' }, /Unrecognized key|unrecognized/i);

    for (let i = 0; i < 5; i++) await makeHook(f.id);
    await bad({}, /at most 5 webhooks/);
  });

  test('ownership', async () => {
    const f = await makeForm('Owned');
    const h = await makeHook(f.id);
    assert.equal((await call('GET', `/api/webhooks/${h.id}`, undefined, otherCookie)).statusCode, 404);
    assert.equal((await call('PUT', `/api/webhooks/${h.id}`, { url: HOOK, events: ['submission.created'] }, otherCookie)).statusCode, 404);
    assert.equal((await call('POST', `/api/webhooks/${h.id}/test`, undefined, otherCookie)).statusCode, 404);
    assert.equal((await call('POST', '/api/webhooks', { formId: f.id, url: HOOK, events: ['submission.created'] }, otherCookie)).statusCode, 404);
    assert.equal((await deliveries(`webhookId=${h.id}`)).total, 0);
    const theirs = await call('GET', `/api/webhooks/deliveries?webhookId=${h.id}`, undefined, otherCookie);
    assert.equal(theirs.json().total, 0);
  });
});

describe('payloads', () => {
  test('JSON with field map, custom headers and signature', async () => {
    const f = await makeForm('Json form');
    const h = await makeHook(f.id, { headers: [{ name: 'Authorization', value: 'Bearer crm-secret-token' }], fieldMap: { full_name: 'name', course: 'program' } });
    await submit(f.key, { extras: ['Hostel'], _meta: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'mba' } });
    await flushWebhooks();

    assert.equal(received.length, 1);
    const req = received[0]!;
    assert.equal(req.headers!['Authorization'], 'Bearer crm-secret-token');
    assert.equal(req.headers!['Content-Type'], 'application/json');
    assert.equal(req.headers!['X-FormFlow-Event'], 'submission.created');
    assert.equal(req.headers!['X-FormFlow-Attempt'], '1');
    const [, t, v1] = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(req.headers!['X-FormFlow-Signature']!)!;
    assert.equal(createHmac('sha256', h.secret).update(`${t}.${req.body}`).digest('hex'), v1);

    const body = JSON.parse(req.body!);
    assert.equal(body.id, req.headers!['X-FormFlow-Delivery']);
    assert.equal(body.submission.data.name, `Lead ${counter}`);
    assert.equal(body.submission.data.program, 'MBA');
    assert.equal(body.submission.data.full_name, undefined, 'mapped key replaces field id');
    assert.equal(body.submission.source, 'google / cpc');
    assert.equal(body.submission.campaign, 'mba');

    const log = await deliveries(`webhookId=${h.id}`);
    assert.equal(log.total, 1);
    assert.equal(log.items[0].status, 'success');
    const detail = (await call('GET', `/api/webhooks/deliveries/${log.items[0].id}`)).json().delivery;
    assert.equal(detail.requestHeaders.Authorization, 'Bear••••', 'custom header values are masked in logs');
    assert.equal(detail.responseBody, 'ok');
    assert.equal(detail.payload.submission.data.full_name, `Lead ${counter}`, 'stored payload keeps original field ids');
    assert.equal(detail.attemptLog.length, 1);
  });

  test('form-urlencoded', async () => {
    const f = await makeForm('Form encoded');
    await makeHook(f.id, { format: 'form', fieldMap: { email: 'contact_email' } });
    await submit(f.key, { extras: ['Hostel', 'Bus'], _meta: { utm_source: 'fb' } });
    await flushWebhooks();
    const req = received[0]!;
    assert.equal(req.headers!['Content-Type'], 'application/x-www-form-urlencoded');
    const p = new URLSearchParams(req.body);
    assert.equal(p.get('ff_event'), 'submission.created');
    assert.equal(p.get('ff_form_name'), 'Form encoded');
    assert.equal(p.get('contact_email'), `lead${counter}-${run}@mail.com`);
    assert.equal(p.get('extras'), 'Hostel, Bus');
    assert.equal(p.get('utm_source'), 'fb');
  });

  test('renderBody applies the current mapping at send time', () => {
    const env = {
      event: 'submission.created' as const,
      createdAt: 'x',
      form: { id: 'f', name: 'F' },
      submission: { id: 's', createdAt: 'y', website: 'w', source: 'Direct', campaign: null, data: { a: 1 }, meta: {} },
    };
    assert.equal(JSON.parse(renderBody('d', env, { format: 'json', fieldMap: '{"a":"b"}' }).body).submission.data.b, 1);
  });

  test('test ping sends sample data', async () => {
    const f = await makeForm('Ping form');
    const h = await makeHook(f.id);
    const res = await call('POST', `/api/webhooks/${h.id}/test`);
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().delivery.status, 'success');
    const body = JSON.parse(received[0]!.body!);
    assert.equal(body.event, 'ping');
    assert.equal(body.submission.data.email, 'test@example.com');
    assert.equal(body.submission.data.course, 'MBA');

    mock(() => ({ status: 404, body: 'not here' }));
    const failed = (await call('POST', `/api/webhooks/${h.id}/test`)).json().delivery;
    assert.equal(failed.status, 'failed');
    assert.equal(failed.responseStatus, 404);
    assert.equal(failed.attempts, 1, 'pings are not retried');
    assert.equal((await call('GET', `/api/webhooks/${h.id}`)).json().webhook.consecutiveFailures, 0, 'pings do not count towards auto-disable');
  });
});

describe('events', () => {
  test('submission.deleted is sent only to subscribed webhooks, for single and bulk deletes', async () => {
    const f = await makeForm('Events');
    const createdOnly = await makeHook(f.id);
    const both = await makeHook(f.id, { events: ['submission.created', 'submission.deleted'] });
    await submit(f.key);
    await submit(f.key);
    await submit(f.key);
    await flushWebhooks();
    assert.equal(received.length, 6);

    const items = (await call('POST', '/api/responses/query', { formId: f.id })).json().items as { id: string }[];
    mock(() => ({ status: 200 }));
    assert.equal((await call('DELETE', `/api/forms/${f.id}/submissions/${items[0]!.id}`)).statusCode, 204);
    await call('POST', '/api/responses/bulk-delete', { ids: [items[1]!.id, items[2]!.id] });
    await flushWebhooks();

    assert.equal(received.length, 3);
    assert.ok(received.every((r) => r.headers!['X-FormFlow-Event'] === 'submission.deleted'));
    const deleted = await deliveries(`webhookId=${both.id}&event=submission.deleted`);
    assert.equal(deleted.total, 3);
    assert.equal((await deliveries(`webhookId=${createdOnly.id}&event=submission.deleted`)).total, 0);
    assert.equal(JSON.parse(received[0]!.body!).submission.data.course, 'MBA', 'deleted payload carries the data');
  });

  test('inactive webhooks receive nothing; no webhook means no status', async () => {
    const f = await makeForm('Inactive');
    await makeHook(f.id, { isActive: false });
    await submit(f.key);
    await flushWebhooks();
    assert.equal(received.length, 0);
    const item = (await call('POST', '/api/responses/query', { formId: f.id })).json().items[0];
    assert.equal(item.webhookStatus, null);
  });
});

describe('retries and failures', () => {
  test('retries with backoff, then succeeds', async () => {
    const f = await makeForm('Retry');
    const h = await makeHook(f.id);
    mock((_r, n) => (n === 1 ? 'network' : n === 2 ? { status: 503, body: 'busy' } : { status: 202 }));
    await submit(f.key);
    await flushWebhooks();
    assert.equal(received.length, 3);
    assert.deepEqual(
      received.map((r) => r.headers!['X-FormFlow-Attempt']),
      ['1', '2', '3'],
    );
    const d = (await deliveries(`webhookId=${h.id}`)).items[0];
    assert.equal(d.status, 'success');
    assert.equal(d.attempts, 3);
    const detail = (await call('GET', `/api/webhooks/deliveries/${d.id}`)).json().delivery;
    assert.equal(detail.attemptLog.length, 3);
    assert.match(detail.attemptLog[0].error, /Connection refused/);
    assert.equal(detail.attemptLog[1].status, 503);
    const item = (await call('POST', '/api/responses/query', { formId: f.id })).json().items[0];
    assert.equal(item.webhookStatus, 'delivered');
  });

  test('summary status: delivered only when every webhook succeeded', async () => {
    const f = await makeForm('Two hooks');
    await makeHook(f.id);
    await call('POST', '/api/webhooks', { formId: f.id, url: 'https://other.example.net/x', events: ['submission.created'] });
    mock((r) => (r.url.includes('other') ? { status: 500 } : { status: 200 }));
    await submit(f.key);
    await flushWebhooks();
    const item = (await call('POST', '/api/responses/query', { formId: f.id })).json().items[0];
    assert.equal(item.webhookStatus, 'failed');
    assert.match(item.webhookError, /HTTP 500/);
  });

  test('410 Gone fails immediately and disables the webhook', async () => {
    const f = await makeForm('Gone');
    const h = await makeHook(f.id);
    mails.length = 0;
    mock(() => ({ status: 410 }));
    await submit(f.key);
    await flushWebhooks();
    assert.equal(received.length, 1, 'no retries after 410');
    const wh = (await call('GET', `/api/webhooks/${h.id}`)).json().webhook;
    assert.equal(wh.isActive, false);
    assert.match(wh.disabledReason, /410/);
    assert.equal(mails.length, 1);
    assert.match(mails[0]!.subject, /Webhook disabled: Gone/);
    assert.deepEqual(mails[0]!.to, [`hooks-${run}@example.com`]);
  });

  test(`auto-disables after ${AUTO_DISABLE_AFTER} failed deliveries; re-enable + retry all failed`, async () => {
    const f = await makeForm('Flaky');
    const h = await makeHook(f.id);
    mails.length = 0;
    mock(() => ({ status: 500 }));
    for (let i = 0; i < AUTO_DISABLE_AFTER; i++) await submit(f.key);
    await flushWebhooks();
    let wh = (await call('GET', `/api/webhooks/${h.id}`)).json().webhook;
    assert.equal(wh.isActive, false);
    assert.equal(wh.consecutiveFailures, AUTO_DISABLE_AFTER);
    assert.match(wh.disabledReason, /in a row/);
    assert.equal(mails.length, 1);
    assert.equal(wh.stats.failed, AUTO_DISABLE_AFTER);

    // While disabled nothing is sent.
    await submit(f.key);
    await flushWebhooks();
    assert.equal(received.length, AUTO_DISABLE_AFTER * 6);

    // Fix the endpoint, re-enable (resets the counter), retry everything that failed.
    mock(() => ({ status: 200 }));
    const put = await call('PUT', `/api/webhooks/${h.id}`, { url: HOOK, events: ['submission.created'], isActive: true });
    assert.equal(put.json().webhook.consecutiveFailures, 0);
    assert.equal(put.json().webhook.disabledReason, null);
    const retry = await call('POST', '/api/webhooks/deliveries/retry-failed', { webhookId: h.id });
    assert.equal(retry.json().queued, AUTO_DISABLE_AFTER);
    await flushWebhooks();
    assert.equal(received.length, AUTO_DISABLE_AFTER);
    assert.equal((await call('POST', '/api/webhooks/deliveries/retry-failed', { webhookId: h.id })).json().queued, 0, 'already redelivered');
    wh = (await call('GET', `/api/webhooks/${h.id}`)).json().webhook;
    assert.equal(wh.stats.success, AUTO_DISABLE_AFTER);
    const statuses = (await call('POST', '/api/responses/query', { formId: f.id, webhook: 'delivered' })).json();
    assert.equal(statuses.total, AUTO_DISABLE_AFTER, 'redelivered responses are now delivered');
  });

  test('manual redeliver and resend from responses', async () => {
    const f = await makeForm('Redeliver');
    const h = await makeHook(f.id);
    mock(() => ({ status: 500 }));
    await submit(f.key);
    await flushWebhooks();
    const original = (await deliveries(`webhookId=${h.id}`)).items[0];
    assert.equal(original.status, 'failed');

    mock(() => ({ status: 200 }));
    const res = await call('POST', `/api/webhooks/deliveries/${original.id}/redeliver`);
    assert.equal(res.statusCode, 202);
    assert.equal(res.json().delivery.redeliveryOf, original.id);
    await flushWebhooks();
    const log = await deliveries(`webhookId=${h.id}`);
    assert.equal(log.total, 2);
    assert.equal(log.counts.success, 1);
    assert.equal(log.counts.failed, 1);
    assert.ok(log.items.find((d: { id: string }) => d.id === original.id).redeliveredAt);

    const ids = (await call('POST', '/api/responses/query', { formId: f.id })).json().items.map((i: { id: string }) => i.id);
    const resend = await call('POST', '/api/responses/resend-webhook', { ids });
    assert.deepEqual(resend.json(), { queued: 1, responses: 1 });
    await flushWebhooks();
    assert.equal(received.length, 2);
    assert.equal((await call('POST', '/api/responses/resend-webhook', { ids }, otherCookie)).json().queued, 0);
  });
});

describe('durable queue', () => {
  test('due deliveries are picked up after a restart, and claimed only once', async () => {
    const f = await makeForm('Durable');
    const h = await makeHook(f.id);
    const d = await prisma.webhookDelivery.create({
      data: {
        webhookId: h.id,
        formId: f.id,
        event: 'submission.created',
        payload: JSON.stringify({ event: 'submission.created', createdAt: 'x', form: { id: f.id, name: 'Durable' }, submission: { id: 's1', createdAt: 'x', website: 'w', source: 'Direct', campaign: null, data: {}, meta: {} } }),
        status: 'retrying',
        attempts: 2,
        maxAttempts: 6,
        nextAttemptAt: new Date(Date.now() + 60_000),
      },
    });
    assert.equal(await processDueDeliveries(), 0, 'not due yet');
    await prisma.webhookDelivery.update({ where: { id: d.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    const [a, b] = await Promise.all([processDueDeliveries(), processDueDeliveries()]);
    assert.equal(a + b, 1, 'two workers, one send');
    assert.equal(received.length, 1);
    assert.equal(received[0]!.headers!['X-FormFlow-Attempt'], '3');
  });

  test('old logs are pruned', async () => {
    const f = await makeForm('Prune');
    const h = await makeHook(f.id);
    await prisma.webhookDelivery.create({
      data: { webhookId: h.id, formId: f.id, event: 'ping', payload: '{}', status: 'success', maxAttempts: 1, completedAt: new Date(Date.now() - 400 * 86_400_000) },
    });
    assert.ok((await pruneDeliveryLogs()) >= 1);
    assert.equal((await deliveries(`webhookId=${h.id}`)).total, 0);
  });

  test('legacy form webhook is migrated', async () => {
    const f = await makeForm('Legacy');
    await prisma.form.update({ where: { id: f.id }, data: { webhookUrl: 'https://legacy.example.net/x', webhookSecret: 'whsec_legacy' } });
    assert.ok((await migrateLegacyWebhooks()) >= 1);
    const [wh] = (await call('GET', `/api/webhooks?formId=${f.id}`)).json().webhooks;
    assert.equal(wh.url, 'https://legacy.example.net/x');
    assert.equal(wh.secret, 'whsec_legacy', 'receivers keep working: same secret');
    const form = await prisma.form.findUniqueOrThrow({ where: { id: f.id } });
    assert.equal(form.webhookUrl, null);
  });
});
