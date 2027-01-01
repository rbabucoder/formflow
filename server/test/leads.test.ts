import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { flushBackground } from '../src/lib/background.js';
import { issueFormToken, verifyFormToken } from '../src/lib/formToken.js';
import { cleanLeadMeta, normalizeForDedupe, sourceLabel } from '../src/lib/leads.js';
import { mailer, type MailMessage } from '../src/lib/notify.js';
import { fetcher, FetchError } from '../src/lib/safeFetch.js';

const run = Date.now().toString(36);
const ORIGIN = { origin: 'http://localhost:5173' };
let app: FastifyInstance;
let cookie = '';
const sent: MailMessage[] = [];

before(async () => {
  fetcher.request = async () => {
    throw new FetchError('network disabled in tests');
  };
  mailer.send = async (msg) => {
    sent.push(msg);
  };
  app = await buildApp();
  await app.ready();
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { name: 'Lead Tester', email: `leads-${run}@example.com`, password: 'supersecret1' },
  });
  const raw = res.headers['set-cookie'];
  cookie = String(Array.isArray(raw) ? raw[0] : raw).split(';')[0]!;
});
after(async () => {
  await app.close();
});

const auth = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, payload, headers: { cookie } });
const loadForm = (key: string) => app.inject({ method: 'GET', url: `/api/public/forms/${key}`, headers: ORIGIN });
async function submit(key: string, payload: object) {
  const token = (await loadForm(key)).json().token;
  return app.inject({ method: 'POST', url: `/api/public/forms/${key}/submissions`, headers: ORIGIN, payload: { ...payload, _t: token } });
}

describe('form token (anti-bot)', () => {
  test('valid, too fast, expired, tampered, wrong form', () => {
    const t0 = 1_700_000_000_000;
    const token = issueFormToken('form_a', t0);
    assert.equal(verifyFormToken('form_a', token, { now: t0 + 5000, minAgeMs: 2000 }), 'ok');
    assert.equal(verifyFormToken('form_a', token, { now: t0 + 500, minAgeMs: 2000 }), 'too_fast');
    assert.equal(verifyFormToken('form_a', token, { now: t0 + 25 * 3600_000, minAgeMs: 0 }), 'expired');
    assert.equal(verifyFormToken('form_b', token, { now: t0 + 5000, minAgeMs: 0 }), 'invalid', 'token is bound to its form');
    assert.equal(verifyFormToken('form_a', token.replace(/^\d+/, String(t0 - 10_000)), { now: t0 + 5000, minAgeMs: 0 }), 'invalid', 'timestamp is signed');
    assert.equal(verifyFormToken('form_a', undefined), 'invalid');
    assert.equal(verifyFormToken('form_a', 'garbage'), 'invalid');
  });
});

describe('lead helpers', () => {
  test('dedupe normalization', () => {
    assert.equal(normalizeForDedupe('email', '  Riya@Mail.COM '), 'riya@mail.com');
    assert.equal(normalizeForDedupe('phone', '+91 98765-43210'), '9876543210');
    assert.equal(normalizeForDedupe('phone', '098765 43210'), '9876543210');
  });

  test('lead meta strips query strings and labels the source', () => {
    const m = cleanLeadMeta({ utm_source: 'google', utm_medium: 'cpc', pageUrl: 'https://college.edu/apply?name=Riya&phone=98', referrer: 'javascript:alert(1)' });
    assert.deepEqual(m, { utm_source: 'google', utm_medium: 'cpc', pageUrl: 'https://college.edu/apply' });
    assert.equal(sourceLabel(m), 'google / cpc');
    assert.equal(sourceLabel(cleanLeadMeta({ referrer: 'https://www.facebook.com/somepage' })), 'facebook.com');
    assert.equal(sourceLabel({}), 'Direct');
  });
});

describe('lead features', () => {
  let formId = '';
  let formKey = '';
  const fields = [
    { id: 'full_name', label: 'Full name', type: 'text', required: true },
    { id: 'email', label: 'Email', type: 'email', required: true },
    { id: 'phone', label: 'Mobile', type: 'phone', required: true, pattern: 'in_mobile' },
    { id: 'about', label: 'About you', type: 'textarea', required: false },
  ];
  const base = { name: 'Evil\r\nBcc: attacker@evil.test', submitLabel: 'Apply', successMessage: 'Thanks', isActive: true, fields };
  const put = (extra: object) => auth('PUT', `/api/forms/${formId}`, { ...base, ...extra });

  test('settings are validated', async () => {
    const created = await auth('POST', '/api/forms', {});
    formId = created.json().form.id;
    formKey = created.json().form.publicKey;

    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    assert.equal((await put({ opensAt: iso(now + 86_400_000), closesAt: iso(now) })).statusCode, 400, 'close before open');
    assert.equal((await put({ maxSubmissions: 0 })).statusCode, 400);
    assert.equal((await put({ notifyEmails: ['not-an-email'] })).statusCode, 400);
    assert.equal((await put({ notifyEmails: ['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com', 'e@x.com', 'f@x.com'] })).statusCode, 400);
    assert.equal((await put({ dedupeFields: ['about'] })).statusCode, 400, 'textarea cannot be a dedupe field');
    assert.equal((await put({ dedupeFields: ['missing'] })).statusCode, 400);
    assert.equal((await put({ opensAt: 'tomorrow' })).statusCode, 400);

    const ok = await put({ dedupeFields: ['email', 'phone'], notifyEmails: ['Admissions@College.test', 'admissions@college.test'] });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.deepEqual(ok.json().form.dedupeFields, ['email', 'phone']);
    assert.deepEqual(ok.json().form.notifyEmails, ['admissions@college.test'], 'emails normalized and de-duplicated');
    assert.equal(ok.json().form.availability, 'open');
  });

  test('lead source is captured, emailed and exported', async () => {
    const res = await submit(formKey, {
      full_name: 'Riya Sharma',
      email: 'Riya@Mail.com',
      phone: '+91 98765 43210',
      _meta: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'btech-2027', pageUrl: 'https://college.edu/apply?ref=x', referrer: 'https://www.google.com/' },
    });
    assert.equal(res.statusCode, 201, res.body);
    await flushBackground();

    const list = await auth('GET', `/api/forms/${formId}/submissions`);
    const item = list.json().items[0];
    assert.equal(item.source, 'google / cpc');
    assert.equal(item.meta.utm_campaign, 'btech-2027');
    assert.equal(item.meta.pageUrl, 'https://college.edu/apply');

    const leadMails = sent.filter((m) => m.subject.startsWith('New response'));
    assert.equal(leadMails.length, 1);
    const mail = leadMails[0]!;
    assert.deepEqual(mail.to, ['admissions@college.test']);
    assert.ok(!/[\r\n]/.test(mail.subject), 'no header injection via form name');
    assert.match(mail.text, /Source: google \/ cpc/);
    assert.match(mail.text, /Full name: Riya Sharma/);
    assert.match(mail.html, /Riya Sharma/);
    assert.match(mail.html, /btech-2027/);

    const csv = await auth('GET', `/api/forms/${formId}/submissions.csv`);
    assert.match(csv.body, /"UTM campaign"/);
    assert.match(csv.body, /"btech-2027"/);
  });

  test('malformed tracking data never blocks a lead', async () => {
    const res = await submit(formKey, { full_name: 'Aman', email: 'aman@mail.com', phone: '9876500001', _meta: { evil: 'x', utm_source: 5 } });
    assert.equal(res.statusCode, 201, res.body);
  });

  test('duplicate email/phone is rejected, case and format insensitive', async () => {
    const dupEmail = await submit(formKey, { full_name: 'Riya Again', email: ' RIYA@mail.com', phone: '9000000001' });
    assert.equal(dupEmail.statusCode, 409);
    assert.match(dupEmail.json().details.fields.email, /already submitted/);

    const dupPhone = await submit(formKey, { full_name: 'Someone', email: 'someone@mail.com', phone: '098765 43210' });
    assert.equal(dupPhone.statusCode, 409);
    assert.ok(dupPhone.json().details.fields.phone);

    // Deleting the original response frees the email/phone again.
    const list = await auth('GET', `/api/forms/${formId}/submissions?q=Riya`);
    assert.equal(list.json().total, 1);
    await auth('DELETE', `/api/forms/${formId}/submissions/${list.json().items[0].id}`);
    assert.equal((await submit(formKey, { full_name: 'Riya Sharma', email: 'riya@mail.com', phone: '9876543210' })).statusCode, 201);
  });

  test('stale or forged tokens are refused', async () => {
    const old = issueFormToken(formId, Date.now() - 25 * 3600_000);
    const res = await app.inject({
      method: 'POST',
      url: `/api/public/forms/${formKey}/submissions`,
      headers: ORIGIN,
      payload: { full_name: 'Late', email: 'late@mail.com', phone: '9876500002', _t: old },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().details.code, 'form_expired');
  });

  test('schedule and response limit', async () => {
    const now = Date.now();
    const closed = await put({ closesAt: new Date(now - 60_000).toISOString(), closedMessage: 'Admissions for 2027 are closed.' });
    assert.equal(closed.json().form.availability, 'closed');
    let pub = (await loadForm(formKey)).json();
    assert.equal(pub.closed, true);
    assert.equal(pub.message, 'Admissions for 2027 are closed.');
    assert.equal(pub.fields, undefined, 'closed forms do not expose fields');
    const late = await app.inject({ method: 'POST', url: `/api/public/forms/${formKey}/submissions`, headers: ORIGIN, payload: { full_name: 'X' } });
    assert.equal(late.statusCode, 410);

    const scheduled = await put({ closesAt: null, opensAt: new Date(now + 86_400_000).toISOString() });
    assert.equal(scheduled.json().form.availability, 'scheduled');
    pub = (await loadForm(formKey)).json();
    assert.equal(pub.closed, true);
    assert.ok(pub.opensAt);

    const count = (await auth('GET', `/api/forms/${formId}`)).json().form.submissionCount;
    const full = await put({ opensAt: null, maxSubmissions: count });
    assert.equal(full.json().form.availability, 'full');
    assert.equal((await loadForm(formKey)).json().closed, true);

    const reopened = await put({ maxSubmissions: count + 1 });
    assert.equal(reopened.json().form.availability, 'open');
    assert.ok((await loadForm(formKey)).json().token);
  });
});
