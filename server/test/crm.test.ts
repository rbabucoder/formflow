import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../src/app.js';
import { prisma } from '../src/db.js';
import { flushBackground } from '../src/lib/background.js';
import { extractContact } from '../src/lib/crm.js';
import { mailer, type MailMessage } from '../src/lib/notify.js';
import { sendDueReminders } from '../src/lib/reminders.js';
import { fetcher, FetchError } from '../src/lib/safeFetch.js';
import { bucketOf, bucketRange, startOfDay } from '../src/lib/stats.js';

const run = Date.now().toString(36);
const ORIGIN = { origin: 'http://localhost:5173' };
const PASSWORD = 'supersecret1';
let app: FastifyInstance;
const mails: MailMessage[] = [];

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const call = (method: Method, url: string, cookie?: string, payload?: object) => app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });

function cookieOf(res: LightMyRequestResponse): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const sid = list.find((c) => c.startsWith('ff_sid=') && !c.startsWith('ff_sid=;'));
  assert.ok(sid, `expected a session cookie (${res.statusCode} ${res.body})`);
  return sid.split(';')[0]!;
}

const email = (n: string) => `crm-${n}-${run}@example.com`;

async function submit(key: string, payload: object) {
  const token = (await app.inject({ method: 'GET', url: `/api/public/forms/${key}`, headers: ORIGIN })).json().token;
  return app.inject({ method: 'POST', url: `/api/public/forms/${key}/submissions`, headers: ORIGIN, payload: { ...payload, _t: token } });
}

before(async () => {
  fetcher.request = async () => {
    throw new FetchError('network disabled in tests');
  };
  mailer.send = async (m) => {
    mails.push(m);
  };
  app = await buildApp();
  await app.ready();
});
after(async () => {
  await app.close();
});

describe('crm helpers', () => {
  test('picks name, email and phone from a submission', () => {
    const fields = [
      { id: 'first_name', label: 'First name', type: 'text', required: true },
      { id: 'last_name', label: 'Surname', type: 'text', required: false },
      { id: 'company_name', label: 'Company name', type: 'text', required: false },
      { id: 'mail', label: 'Your email', type: 'email', required: true },
      { id: 'mob', label: 'Mobile', type: 'phone', required: true },
    ] as const;
    const c = extractContact(fields as never, { first_name: 'Riya', last_name: 'Sharma', company_name: 'Acme', mail: ' Riya@Mail.COM ', mob: '+91 98765-43210' });
    assert.deepEqual(c, { name: 'Riya Sharma', email: 'riya@mail.com', phone: '9876543210' });
  });

  test('day buckets and timezone boundaries', () => {
    assert.equal(bucketOf('2026-12-30', 'week'), '2026-12-28', 'weeks start on Monday');
    assert.equal(bucketOf('2026-12-30', 'month'), '2026-12');
    assert.deepEqual(bucketRange('2026-01-30', '2026-03-02', 'month'), ['2026-01', '2026-02', '2026-03']);
    assert.equal(startOfDay('2026-12-30', 'Asia/Kolkata').toISOString(), '2026-12-29T18:30:00.000Z');
    assert.equal(startOfDay('2026-07-01', 'America/New_York').toISOString(), '2026-07-01T04:00:00.000Z');
  });
});

describe('crm and analytics', () => {
  let owner = '';
  let viewer = '';
  let ownerId = '';
  let formId = '';
  let formKey = '';
  let leadA = '';

  test('setup: company, viewer and a form', async () => {
    const reg = await call('POST', '/api/auth/register', undefined, { name: 'Crm Owner', email: email('owner'), password: PASSWORD, company: 'Crm Co' });
    assert.equal(reg.statusCode, 201, reg.body);
    owner = cookieOf(reg);
    ownerId = (await call('GET', '/api/auth/me', owner)).json().user.id;

    const roles = (await call('GET', '/api/company/roles', owner)).json().items as { id: string; name: string }[];
    const role = roles.find((r) => r.name === 'Viewer')!;
    assert.equal((await call('POST', '/api/company/invites', owner, { email: email('viewer'), roleId: role.id })).statusCode, 201);
    await flushBackground();
    const m = [...mails].reverse().find((x) => x.to.includes(email('viewer')) && x.text.includes('/invite/'));
    const token = /\/invite\/([A-Za-z0-9_-]+)/.exec(m!.text)![1]!;
    viewer = cookieOf(await call('POST', `/api/auth/invites/${token}/accept`, undefined, { name: 'Crm Viewer', password: PASSWORD }));

    const created = await call('POST', '/api/forms', owner, {});
    formId = created.json().form.id;
    formKey = created.json().form.publicKey;
    const put = await call('PUT', `/api/forms/${formId}`, owner, {
      name: 'Admissions',
      submitLabel: 'Apply',
      successMessage: 'Thanks',
      isActive: true,
      fields: [
        { id: 'full_name', label: 'Full name', type: 'text', required: true },
        { id: 'email', label: 'Email', type: 'email', required: true },
        { id: 'phone', label: 'Mobile', type: 'phone', required: false },
      ],
    });
    assert.equal(put.statusCode, 200, put.body);
  });

  test('every submission becomes a lead linked to one customer', async () => {
    assert.equal((await submit(formKey, { full_name: 'Riya Sharma', email: 'Riya@Example.com', phone: '+91 98765 43210', _meta: { utm_source: 'google', utm_medium: 'cpc' } })).statusCode, 201);
    assert.equal((await submit(formKey, { full_name: 'Riya S', email: 'riya@example.com' })).statusCode, 201);
    assert.equal((await submit(formKey, { full_name: 'Aman Gupta', email: 'aman@example.com' })).statusCode, 201);
    const start = await app.inject({ method: 'POST', url: `/api/public/forms/${formKey}/events`, headers: ORIGIN, payload: { type: 'start' } });
    assert.equal(start.statusCode, 204);
    for (let i = 0; i < 4; i++) await app.inject({ method: 'POST', url: `/api/public/forms/${formKey}/events`, headers: ORIGIN, payload: { type: 'start' } });

    const list = await call('GET', '/api/leads?sort=createdAt&dir=asc', owner);
    assert.equal(list.statusCode, 200, list.body);
    const body = list.json();
    assert.equal(body.total, 3);
    assert.equal(body.counts.new, 3);
    const [a, b, c] = body.items;
    leadA = a.id;
    assert.equal(a.name, 'Riya Sharma');
    assert.equal(a.email, 'riya@example.com');
    assert.equal(a.phone, '9876543210');
    assert.equal(a.source, 'google / cpc');
    assert.equal(a.contactId, b.contactId, 'same email → same customer');
    assert.notEqual(a.contactId, c.contactId);

    const search = await call('GET', '/api/leads?q=98765', owner);
    assert.equal(search.json().total, 1, 'search by phone digits');
    assert.equal((await call('GET', '/api/leads?q=aman', owner)).json().total, 1, 'search by name');

    const detail = (await call('GET', `/api/leads/${leadA}`, owner)).json();
    assert.equal(detail.contact.otherLeads.length, 1, 'interaction history across leads');
    assert.equal(detail.activities[0].type, 'created');

    const customers = (await call('GET', '/api/contacts', owner)).json();
    assert.equal(customers.total, 2);
    assert.equal(customers.items.find((x: { email: string }) => x.email === 'riya@example.com').leads, 2);
  });

  test('status, assignment, notes and follow-ups', async () => {
    assert.equal((await call('PATCH', `/api/leads/${leadA}`, viewer, { status: 'contacted' })).statusCode, 403, 'viewer cannot change leads');
    assert.equal((await call('PATCH', `/api/leads/${leadA}`, owner, { status: 'bogus' })).statusCode, 400);

    const upd = await call('PATCH', `/api/leads/${leadA}`, owner, { status: 'converted', assigneeId: ownerId });
    assert.equal(upd.statusCode, 200, upd.body);
    const lead = await prisma.submission.findUniqueOrThrow({ where: { id: leadA } });
    assert.equal(lead.status, 'converted');
    assert.ok(lead.convertedAt);
    assert.equal(lead.assigneeId, ownerId);

    const outsider = await call('PATCH', `/api/leads/${leadA}`, owner, { assigneeId: 'not-a-member' });
    assert.equal(outsider.statusCode, 400, 'only company members can be assigned');

    assert.equal((await call('POST', `/api/leads/${leadA}/activities`, owner, { type: 'call', body: 'Spoke to Riya, wants hostel info' })).statusCode, 201);

    const past = new Date(Date.now() - 60_000).toISOString();
    const fu = await call('POST', `/api/leads/${leadA}/follow-ups`, owner, { dueAt: past, note: 'Send fee structure' });
    assert.equal(fu.statusCode, 201, fu.body);
    const after1 = await prisma.submission.findUniqueOrThrow({ where: { id: leadA } });
    assert.equal(after1.nextFollowUpAt?.toISOString(), past);

    const summary = (await call('GET', '/api/follow-ups/summary', owner)).json();
    assert.equal(summary.overdue, 1);
    assert.equal((await call('GET', '/api/leads?followUp=overdue', owner)).json().total, 1);
    const mine = (await call('GET', '/api/follow-ups?when=overdue', owner)).json();
    assert.equal(mine.items[0].lead.name, 'Riya Sharma');

    mails.length = 0;
    assert.equal(await sendDueReminders(), 1);
    assert.match(mails[0]!.subject, /Follow-up due: Riya Sharma/);
    assert.equal(await sendDueReminders(), 0, 'reminded only once');

    const done = await call('PATCH', `/api/follow-ups/${fu.json().id}`, owner, { done: true });
    assert.equal(done.statusCode, 200);
    assert.equal((await prisma.submission.findUniqueOrThrow({ where: { id: leadA } })).nextFollowUpAt, null);

    const types = (await call('GET', `/api/leads/${leadA}`, owner)).json().activities.map((a: { type: string }) => a.type);
    for (const t of ['created', 'status', 'assigned', 'call', 'followup_added', 'followup_done']) assert.ok(types.includes(t), `timeline has ${t}`);

    const bulk = await call('POST', '/api/leads/bulk', owner, { ids: [leadA, 'someone-else'], status: 'lost' });
    assert.equal(bulk.json().changed, 1);
    await call('PATCH', `/api/leads/${leadA}`, owner, { status: 'converted' });

    const log = await prisma.auditLog.findMany({ where: { actorEmail: email('owner'), action: { startsWith: 'lead' } } });
    assert.ok(log.some((l) => l.action === 'lead.status_changed'));
  });

  test('analytics overview, form analytics and reports', async () => {
    const ov = await call('GET', '/api/analytics/overview', viewer);
    assert.equal(ov.statusCode, 200, ov.body);
    const o = ov.json();
    assert.equal(o.totals.submissions, 3);
    assert.equal(o.totals.views, 3);
    assert.equal(o.totals.starts, 5);
    assert.equal(o.totals.incomplete, 2);
    assert.equal(o.totals.converted, 1);
    assert.equal(o.totals.leadConversionRate, 33.3);
    assert.equal(o.range.interval, 'day');
    assert.equal(o.series.length, 30);
    assert.equal(o.series.at(-1).submissions, 3);
    assert.equal(o.topForms[0].name, 'Admissions');
    assert.ok(o.sources.some((s: { source: string }) => s.source === 'google / cpc'));
    assert.equal(o.team.find((t: { id: string }) => t.id === ownerId).converted, 1);
    assert.equal(o.team.find((t: { id: string }) => t.id === ownerId).role, 'Owner', 'team rows carry the role');
    const people = (await call('GET', '/api/leads/assignees', owner)).json() as { name: string; role: string }[];
    assert.deepEqual(people.map((x) => x.role).sort(), ['Owner', 'Viewer']);
    assert.match((await call('GET', '/api/reports/team?format=csv', owner)).body, /"Team member","Role"/);

    const monthly = (await call('GET', '/api/analytics/overview?from=2026-01-01&to=2026-12-31&interval=month', owner)).json();
    assert.equal(monthly.series.length, 12);
    assert.equal((await call('GET', '/api/analytics/overview?from=2026-02-01&to=2026-01-01', owner)).statusCode, 400);

    const forms = (await call('GET', '/api/analytics/forms', owner)).json();
    assert.equal(forms.forms[0].submissions, 3);
    assert.equal(forms.forms[0].change, null, 'no previous data → no % change');

    const csv = await call('GET', '/api/reports/forms?format=csv', owner);
    assert.equal(csv.statusCode, 200);
    assert.match(String(csv.headers['content-type']), /text\/csv/);
    assert.match(csv.body, /"Admissions"/);
    for (const type of ['conversions', 'daily', 'team']) assert.equal((await call('GET', `/api/reports/${type}`, owner)).statusCode, 200, type);
    const leadsReport = (await call('GET', '/api/reports/leads', owner)).json();
    assert.equal(leadsReport.rows.length, 3);
    assert.equal((await call('GET', '/api/reports/leads', viewer)).statusCode, 403, 'lead report needs export permission');

    const exp = await call('POST', '/api/responses/export', owner, { query: { formId, status: 'converted' }, format: 'csv' });
    assert.equal(exp.statusCode, 200, exp.body);
    assert.match(exp.body, /"Lead status","Assigned to"/);
    assert.match(exp.body, /"converted"/);
    assert.equal(exp.headers['x-export-count'], '1');
  });

  test('other companies cannot see these leads', async () => {
    const reg = await call('POST', '/api/auth/register', undefined, { name: 'Other', email: email('other'), password: PASSWORD, company: 'Other Co' });
    const other = cookieOf(reg);
    assert.equal((await call('GET', `/api/leads/${leadA}`, other)).statusCode, 404);
    assert.equal((await call('PATCH', `/api/leads/${leadA}`, other, { status: 'lost' })).statusCode, 404);
    assert.equal((await call('GET', '/api/leads', other)).json().total, 0);
    assert.equal((await call('GET', '/api/analytics/overview', other)).json().totals.submissions, 0);
  });
});
