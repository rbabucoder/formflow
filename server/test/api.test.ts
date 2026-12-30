import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../src/app.js';
import { prisma } from '../src/db.js';
import { resolver } from '../src/lib/domains.js';
import { fetcher, FetchError } from '../src/lib/safeFetch.js';
import { normalizeHostname, checkOrigin } from '../src/lib/domains.js';

let app: FastifyInstance;
// Unique per run, so tests never need to wipe the database.
const run = Date.now().toString(36);
const adminEmail = `admin-${run}@example.com`;
const otherEmail = `other-${run}@example.com`;

before(async () => {
  // No real network in tests: site fetches (meta/file verification, webhooks) fail unless a test mocks them.
  fetcher.request = async () => {
    throw new FetchError('network disabled in tests');
  };
  app = await buildApp();
  await app.ready();
});
after(async () => {
  await app.close();
});

function sessionCookie(res: LightMyRequestResponse): string {
  const raw = res.headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  assert.ok(first, 'expected a Set-Cookie header');
  return first.split(';')[0]!;
}

describe('domain helpers', () => {
  test('normalizeHostname cleans pasted URLs and rejects non-public hosts', () => {
    assert.equal(normalizeHostname('https://WWW.Example.com/contact?x=1'), 'www.example.com');
    assert.equal(normalizeHostname('example.co.in:8080'), 'example.co.in');
    assert.equal(normalizeHostname('localhost'), null);
    assert.equal(normalizeHostname('192.168.1.1'), null);
    assert.equal(normalizeHostname('not a domain'), null);
    assert.equal(normalizeHostname('javascript:alert(1)'), null);
  });

  test('checkOrigin covers subdomains but not look-alikes', () => {
    const opts = { allowLocalhost: false, requireHttps: true };
    const D = [{ hostname: 'example.com', includeSubdomains: true }];
    assert.equal(checkOrigin('https://apply.example.com', D, opts).allowed, true);
    assert.equal(checkOrigin('https://example.com', D, opts).allowed, true);
    assert.equal(checkOrigin('https://evilexample.com', D, opts).allowed, false);
    assert.equal(checkOrigin('https://example.com.evil.io', D, opts).allowed, false);
    assert.equal(checkOrigin('http://example.com', D, opts).allowed, false);
    assert.equal(checkOrigin('http://localhost:3000', [], opts).allowed, false);
    assert.equal(checkOrigin(undefined, D, opts).allowed, false);
  });
});

describe('API flow', () => {
  let cookie = '';
  let formId = '';
  let formKey = '';
  let domainId = '';
  /** Domains are managed by the platform admin, per company. */
  let domainsUrl = '';

  test('register, duplicate register, and auth guard', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { name: 'Admin', email: adminEmail.toUpperCase(), password: 'supersecret1' },
    });
    assert.equal(res.statusCode, 201, res.body);
    cookie = sessionCookie(res);
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    assert.equal(me.json().user.email, adminEmail);
    await prisma.user.update({ where: { email: adminEmail }, data: { isPlatformAdmin: true } });
    domainsUrl = `/api/admin/companies/${me.json().org.id}/domains`;
    assert.equal(me.json().role.isOwner, true, 'sign-up makes you the owner of a new company');
    assert.match(String(res.headers['set-cookie']), /HttpOnly/i);

    const dup = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { name: 'X', email: adminEmail, password: 'supersecret1' },
    });
    assert.equal(dup.statusCode, 409);

    const weak = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { name: 'X', email: 'x@example.com', password: 'short' },
    });
    assert.equal(weak.statusCode, 400);

    assert.equal((await app.inject({ method: 'GET', url: '/api/forms' })).statusCode, 401);
    assert.equal((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode, 200);
  });

  test('login rejects wrong password', async () => {
    const bad = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: adminEmail, password: 'wrong-password' },
    });
    assert.equal(bad.statusCode, 401);
    const good = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: adminEmail, password: 'supersecret1' },
    });
    assert.equal(good.statusCode, 200);
  });

  test('create and update a form', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/forms', headers: { cookie }, payload: {} });
    assert.equal(created.statusCode, 201, created.body);
    const form = created.json().form;
    formId = form.id;
    formKey = form.publicKey;
    assert.equal(form.fields.length, 3);

    const dupIds = await app.inject({
      method: 'PUT',
      url: `/api/forms/${formId}`,
      headers: { cookie },
      payload: {
        name: 'Admissions',
        submitLabel: 'Apply',
        successMessage: 'Thanks!',
        isActive: true,
        fields: [
          { id: 'a', label: 'A', type: 'text', required: false },
          { id: 'a', label: 'B', type: 'text', required: false },
        ],
      },
    });
    assert.equal(dupIds.statusCode, 400);

    const noOptions = await app.inject({
      method: 'PUT',
      url: `/api/forms/${formId}`,
      headers: { cookie },
      payload: {
        name: 'Admissions',
        submitLabel: 'Apply',
        successMessage: 'Thanks!',
        isActive: true,
        fields: [{ id: 'course', label: 'Course', type: 'select', required: true }],
      },
    });
    assert.equal(noOptions.statusCode, 400);

    const ok = await app.inject({
      method: 'PUT',
      url: `/api/forms/${formId}`,
      headers: { cookie },
      payload: {
        name: 'Admissions 2027',
        submitLabel: 'Apply now',
        successMessage: 'Thanks, we will call you.',
        isActive: true,
        fields: [
          { id: 'full_name', label: 'Full name', type: 'text', required: true },
          { id: 'email', label: 'Email', type: 'email', required: true },
          { id: 'course', label: 'Course', type: 'select', required: true, options: ['B.Tech', 'MBA'] },
          { id: 'interests', label: 'Interests', type: 'checkbox', required: false, options: ['Hostel', 'Scholarship'] },
        ],
      },
    });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(ok.json().form.fields.length, 4);
  });

  test('another user cannot see the form', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { name: 'Other', email: otherEmail, password: 'supersecret2' },
    });
    const otherCookie = sessionCookie(res);
    const get = await app.inject({ method: 'GET', url: `/api/forms/${formId}`, headers: { cookie: otherCookie } });
    assert.equal(get.statusCode, 404);
    const del = await app.inject({ method: 'DELETE', url: `/api/forms/${formId}`, headers: { cookie: otherCookie } });
    assert.equal(del.statusCode, 404);
  });

  test('domain add + DNS verification', async () => {
    const invalid = await app.inject({ method: 'POST', url: domainsUrl, headers: { cookie }, payload: { hostname: 'localhost' } });
    assert.equal(invalid.statusCode, 400);

    const added = await app.inject({
      method: 'POST',
      url: domainsUrl,
      headers: { cookie },
      payload: { hostname: 'https://College.example.edu/admissions' },
    });
    assert.equal(added.statusCode, 201, added.body);
    const domain = added.json().domain;
    domainId = domain.id;
    assert.equal(domain.hostname, 'college.example.edu');
    assert.equal(domain.verified, false);
    assert.equal(domain.instructions.dns.name, '_formflow-verify.college.example.edu');

    const again = await app.inject({ method: 'POST', url: domainsUrl, headers: { cookie }, payload: { hostname: 'college.example.edu' } });
    assert.equal(again.statusCode, 409);

    const original = resolver.resolveTxt;
    try {
      resolver.resolveTxt = async () => [['some-other-record']];
      const fail = await app.inject({ method: 'POST', url: `${domainsUrl}/${domainId}/verify`, headers: { cookie } });
      assert.equal(fail.statusCode, 422);

      resolver.resolveTxt = async (name) => {
        assert.equal(name, domain.instructions.dns.name);
        return [[domain.instructions.dns.value.slice(0, 10), domain.instructions.dns.value.slice(10)]]; // TXT records may be chunked
      };
      const pass = await app.inject({ method: 'POST', url: `${domainsUrl}/${domainId}/verify`, headers: { cookie } });
      assert.equal(pass.statusCode, 200, pass.body);
      assert.equal(pass.json().domain.verified, true);
    } finally {
      resolver.resolveTxt = original;
    }
  });

  test('public form only loads on verified origins', async () => {
    const url = `/api/public/forms/${formKey}`;
    const evil = await app.inject({ method: 'GET', url, headers: { origin: 'https://evil.example.org' } });
    assert.equal(evil.statusCode, 403);

    const none = await app.inject({ method: 'GET', url });
    assert.equal(none.statusCode, 403);

    const sub = await app.inject({ method: 'GET', url, headers: { origin: 'https://www.college.example.edu' } });
    assert.equal(sub.statusCode, 200, sub.body);
    assert.equal(sub.headers['access-control-allow-origin'], 'https://www.college.example.edu');
    assert.equal(sub.headers['access-control-allow-credentials'], undefined);
    assert.equal(sub.json().name, 'Admissions 2027');
    assert.equal(sub.json().userId, undefined, 'must not leak internal fields');

    const local = await app.inject({ method: 'GET', url, headers: { origin: 'http://localhost:5173' } });
    assert.equal(local.statusCode, 200, 'localhost allowed in dev/test');

    const missing = await app.inject({ method: 'GET', url: '/api/public/forms/nope', headers: { origin: 'http://localhost:5173' } });
    assert.equal(missing.statusCode, 404);

    const preflight = await app.inject({ method: 'OPTIONS', url: `${url}/submissions`, headers: { origin: 'https://college.example.edu' } });
    assert.equal(preflight.statusCode, 204);
  });

  test('submissions are validated against the form', async () => {
    const url = `/api/public/forms/${formKey}/submissions`;
    const origin = 'https://college.example.edu';
    const post = async (payload: unknown, o = origin) => {
      // Like the widget: load the form first to get its signed token.
      const { token } = (await app.inject({ method: 'GET', url: `/api/public/forms/${formKey}`, headers: { origin } })).json();
      return app.inject({ method: 'POST', url, headers: { origin: o }, payload: { ...(payload as object), _t: token } });
    };

    const noToken = await app.inject({ method: 'POST', url, headers: { origin }, payload: { full_name: 'X', email: 'x@y.com', course: 'MBA' } });
    assert.equal(noToken.statusCode, 400, 'direct API posts without a form token are rejected');
    assert.equal(noToken.json().details.code, 'form_expired');

    const fromEvil = await post({ full_name: 'X', email: 'x@y.com', course: 'MBA' }, 'https://evil.example.org');
    assert.equal(fromEvil.statusCode, 403);

    const missing = await post({ email: 'bad' });
    assert.equal(missing.statusCode, 400);
    const errs = missing.json().details.fields;
    assert.equal(errs.full_name, 'This field is required');
    assert.equal(errs.email, 'Enter a valid email address');
    assert.ok(errs.course);

    const badOption = await post({ full_name: 'A', email: 'a@b.com', course: 'Astrology' });
    assert.equal(badOption.statusCode, 400);

    const unknown = await post({ full_name: 'A', email: 'a@b.com', course: 'MBA', isAdmin: true });
    assert.equal(unknown.statusCode, 400);

    const ok = await post({ full_name: '  =HYPERLINK("x")  ', email: 'Student@Mail.com', course: 'MBA', interests: ['Hostel', 'Hostel'] });
    assert.equal(ok.statusCode, 201, ok.body);
    assert.equal(ok.json().message, 'Thanks, we will call you.');

    const bot = await post({ full_name: 'Bot', email: 'bot@spam.com', course: 'MBA', _hp: 'gotcha' });
    assert.equal(bot.statusCode, 201, 'bots get a fake success');
  });

  test('owner can list and export submissions (bot not stored)', async () => {
    const list = await app.inject({ method: 'GET', url: `/api/forms/${formId}/submissions`, headers: { cookie } });
    assert.equal(list.statusCode, 200);
    const body = list.json();
    assert.equal(body.total, 1);
    assert.equal(body.items[0].data.email, 'student@mail.com');
    assert.deepEqual(body.items[0].data.interests, ['Hostel']);
    assert.equal(body.items[0].originHost, 'college.example.edu');

    const csv = await app.inject({ method: 'GET', url: `/api/forms/${formId}/submissions.csv`, headers: { cookie } });
    assert.equal(csv.statusCode, 200);
    assert.match(csv.headers['content-type'] as string, /text\/csv/);
    assert.ok(csv.body.includes(`"'=HYPERLINK(""x"")"`), 'formula injection must be neutralized');
  });

  test('inactive form is not served publicly', async () => {
    const current = (await app.inject({ method: 'GET', url: `/api/forms/${formId}`, headers: { cookie } })).json().form;
    const { name, fields, submitLabel, successMessage } = current;
    const upd = await app.inject({
      method: 'PUT',
      url: `/api/forms/${formId}`,
      headers: { cookie },
      payload: { name, fields, submitLabel, successMessage, isActive: false },
    });
    assert.equal(upd.statusCode, 200, upd.body);
    const res = await app.inject({ method: 'GET', url: `/api/public/forms/${formKey}`, headers: { origin: 'https://college.example.edu' } });
    assert.equal(res.statusCode, 404);
  });

  test('logout invalidates the session', async () => {
    const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    assert.equal(out.statusCode, 204);
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    assert.equal(me.statusCode, 401);
  });
});
