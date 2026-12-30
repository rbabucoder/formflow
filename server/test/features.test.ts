import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { prisma } from '../src/db.js';
import { extractMetaContents, resolver } from '../src/lib/domains.js';
import { checkAndRecord } from '../src/lib/reverify.js';
import { assertSafeUrl, fetcher, FetchError, isPublicIp, safeRequest, type SafeRequest, type SafeResponse } from '../src/lib/safeFetch.js';
import { flushWebhooks } from '../src/lib/webhooks.js';

const run = Date.now().toString(36);
let app: FastifyInstance;
let cookie = '';
/** Domains are managed by the platform admin, per company. */
let domainsUrl = '';

const networkOff = async (): Promise<SafeResponse> => {
  throw new FetchError('network disabled in tests');
};
function mockFetch(handler: (req: SafeRequest) => SafeResponse | undefined) {
  fetcher.request = async (req) => {
    const res = handler(req);
    if (!res) throw new FetchError(`no mock for ${req.url}`);
    return res;
  };
}
const ok = (url: string, body: string, status = 200, headers: Record<string, string> = {}): SafeResponse => ({ url, body, status, headers });

/** Like the widget: load the form first to get a signed token. */
async function formToken(key: string): Promise<string | undefined> {
  const res = await app.inject({ method: 'GET', url: `/api/public/forms/${key}`, headers: { origin: 'http://localhost:5173' } });
  return res.json().token;
}

async function call(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object, headers: Record<string, string> = {}) {
  const publicSubmit = /^\/api\/public\/forms\/([^/]+)\/submissions$/.exec(url);
  if (method === 'POST' && publicSubmit && payload && !('_t' in payload)) payload = { ...payload, _t: await formToken(publicSubmit[1]!) };
  return app.inject({ method, url, payload, headers: { cookie, ...headers } });
}

before(async () => {
  fetcher.request = networkOff;
  resolver.resolveTxt = async () => {
    throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' });
  };
  app = await buildApp();
  await app.ready();
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { name: 'Feature Tester', email: `features-${run}@example.com`, password: 'supersecret1' },
  });
  assert.equal(res.statusCode, 201, res.body);
  const raw = res.headers['set-cookie'];
  cookie = String(Array.isArray(raw) ? raw[0] : raw).split(';')[0]!;
  const me = (await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).json();
  await prisma.user.update({ where: { id: me.user.id }, data: { isPlatformAdmin: true } });
  domainsUrl = `/api/admin/companies/${me.org.id}/domains`;
});
after(async () => {
  await app.close();
});
beforeEach(() => {
  fetcher.request = networkOff;
});

describe('SSRF protection', () => {
  test('isPublicIp blocks private, loopback, link-local and metadata ranges', () => {
    for (const ip of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '192.168.1.5', '172.16.0.1', '100.64.0.1', '0.0.0.0', '::1', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1']) {
      assert.equal(isPublicIp(ip), false, ip);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(isPublicIp(ip), true, ip);
  });

  test('assertSafeUrl rejects dangerous URLs', () => {
    for (const url of ['http://example.com', 'ftp://example.com', 'https://user:pw@example.com', 'https://localhost/x', 'https://169.254.169.254/latest', 'https://[::1]/', 'not a url']) {
      assert.throws(() => assertSafeUrl(url), FetchError, url);
    }
    assert.equal(assertSafeUrl('https://hooks.example.net/in').hostname, 'hooks.example.net');
    assert.doesNotThrow(() => assertSafeUrl('http://example.com', { allowHttp: true }));
  });

  test('safeRequest refuses private IP literals before connecting', async () => {
    await assert.rejects(safeRequest({ url: 'https://127.0.0.1/' }), FetchError);
    await assert.rejects(safeRequest({ url: 'https://10.1.2.3/' }), FetchError);
  });

  test('meta tag parser handles any attribute order and quoting', () => {
    const html = `<head><meta charset="utf-8"><META content='tok1' NAME="formflow-site-verification"><meta name=formflow-site-verification content=tok2 /></head>`;
    assert.deepEqual(extractMetaContents(html), ['tok1', 'tok2']);
  });
});

describe('features', () => {
  let formId = '';
  let formKey = '';
  const domainIds: Record<string, string> = {};
  const tokens: Record<string, string> = {};

  const fieldDefs = [
    { id: 'full_name', label: 'Name', type: 'text', required: true, minLength: 2, pattern: 'letters' },
    { id: 'mobile', label: 'Mobile', type: 'phone', required: true, pattern: 'in_mobile' },
    { id: 'pan', label: 'PAN', type: 'text', required: false, pattern: 'pan' },
    { id: 'age', label: 'Age', type: 'number', required: false, min: 17, max: 30 },
    { id: 'dob', label: 'Date of birth', type: 'date', required: false, dateRule: 'past' },
  ];
  const baseForm = { name: 'Rules form', submitLabel: 'Send', successMessage: 'Done', isActive: true };

  test('field rule definitions are validated', async () => {
    const created = await call('POST', '/api/forms', {});
    assert.equal(created.statusCode, 201);
    formId = created.json().form.id;
    formKey = created.json().form.publicKey;

    const badLength = await call('PUT', `/api/forms/${formId}`, {
      ...baseForm,
      fields: [{ id: 'a', label: 'A', type: 'text', required: false, minLength: 10, maxLength: 5 }],
    });
    assert.equal(badLength.statusCode, 400);
    const badRange = await call('PUT', `/api/forms/${formId}`, {
      ...baseForm,
      fields: [{ id: 'a', label: 'A', type: 'number', required: false, min: 10, max: 5 }],
    });
    assert.equal(badRange.statusCode, 400);
    const badPattern = await call('PUT', `/api/forms/${formId}`, {
      ...baseForm,
      fields: [{ id: 'a', label: 'A', type: 'text', required: false, pattern: '(a+)+$' }],
    });
    assert.equal(badPattern.statusCode, 400, 'custom regex must be rejected');

    const good = await call('PUT', `/api/forms/${formId}`, { ...baseForm, fields: fieldDefs });
    assert.equal(good.statusCode, 200, good.body);

    const meta = await call('GET', '/api/forms/meta');
    assert.ok(meta.json().patterns.some((p: { key: string }) => p.key === 'in_mobile'));
  });

  test('public form exposes preset regex and submissions follow the rules', async () => {
    const origin = { origin: 'http://localhost:5173' };
    const pub = await call('GET', `/api/public/forms/${formKey}`, undefined, origin);
    assert.equal(pub.statusCode, 200);
    const mobile = pub.json().fields.find((f: { id: string }) => f.id === 'mobile');
    assert.ok(mobile.patternSource && mobile.patternMessage);

    const url = `/api/public/forms/${formKey}/submissions`;
    const bad = await call('POST', url, { full_name: 'R2D2', mobile: '12345', pan: 'XYZ', age: 40, dob: '2999-01-01' }, origin);
    assert.equal(bad.statusCode, 400);
    const errs = bad.json().details.fields;
    assert.equal(errs.full_name, 'Use letters only');
    assert.equal(errs.mobile, 'Enter a valid 10-digit Indian mobile number');
    assert.match(errs.pan, /PAN/);
    assert.equal(errs.age, 'Must be at most 30');
    assert.equal(errs.dob, 'Date must be in the past');

    const short = await call('POST', url, { full_name: 'A', mobile: '9876543210' }, origin);
    assert.equal(short.json().details.fields.full_name, 'Enter at least 2 characters');

    const good = await call('POST', url, { full_name: 'Riya Sharma', mobile: '+91 98765 43210', pan: 'abcde1234f', age: '21', dob: '2004-05-06' }, origin);
    assert.equal(good.statusCode, 201, good.body);
    const list = await call('GET', `/api/forms/${formId}/submissions`);
    assert.equal(list.json().items[0].data.pan, 'ABCDE1234F', 'PAN normalized to uppercase');
    assert.equal(list.json().items[0].data.age, 21);
    assert.equal(list.json().items[0].webhookStatus, null);
  });

  test('add domains for each verification method', async () => {
    for (const host of [`meta-${run}.example`, `file-${run}.example`, `redir-${run}.example`]) {
      const res = await call('POST', domainsUrl, { hostname: host });
      assert.equal(res.statusCode, 201, res.body);
      const d = res.json().domain;
      domainIds[host] = d.id;
      tokens[host] = d.instructions.file.content.replace('formflow-verify=', '');
      assert.equal(d.status, 'pending');
      assert.equal(d.includeSubdomains, true);
      assert.match(d.instructions.meta.tag, /formflow-site-verification/);
    }
  });

  test('meta tag verification', async () => {
    const host = `meta-${run}.example`;
    mockFetch((req) =>
      req.url === `https://${host}/` ? ok(req.url, `<html><head><meta name="formflow-site-verification" content="${tokens[host]}"></head></html>`) : undefined,
    );
    const res = await call('POST', `${domainsUrl}/${domainIds[host]}/verify`);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().domain.method, 'meta');
    assert.equal(res.json().domain.status, 'verified');
    const dnsCheck = res.json().checks.find((c: { method: string }) => c.method === 'dns');
    assert.equal(dnsCheck.ok, false);
  });

  test('file verification follows apex -> www redirect', async () => {
    const host = `file-${run}.example`;
    const path = '/.well-known/formflow-verify.txt';
    mockFetch((req) => {
      if (req.url === `https://${host}${path}`) return ok(req.url, '', 301, { location: `https://www.${host}${path}` });
      if (req.url === `https://www.${host}${path}`) return ok(req.url, `formflow-verify=${tokens[host]}\n`);
      return undefined;
    });
    const res = await call('POST', `${domainsUrl}/${domainIds[host]}/verify`, { method: 'file' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().domain.method, 'file');
  });

  test('redirect to a different site is refused', async () => {
    const host = `redir-${run}.example`;
    mockFetch((req) =>
      req.url.startsWith(`https://${host}/`) ? ok(req.url, '', 302, { location: `https://attacker.example/proof.txt` }) : ok(req.url, `formflow-verify=${tokens[host]}`),
    );
    const res = await call('POST', `${domainsUrl}/${domainIds[host]}/verify`, { method: 'file' });
    assert.equal(res.statusCode, 422);
    assert.match(res.json().details.checks[0].detail, /different site/);
  });

  test('includeSubdomains toggle', async () => {
    const host = `meta-${run}.example`;
    const get = (origin: string) => call('GET', `/api/public/forms/${formKey}`, undefined, { origin });
    assert.equal((await get(`https://www.${host}`)).statusCode, 200);
    const patch = await call('PATCH', `${domainsUrl}/${domainIds[host]}`, { includeSubdomains: false });
    assert.equal(patch.json().domain.includeSubdomains, false);
    assert.equal((await get(`https://www.${host}`)).statusCode, 403);
    assert.equal((await get(`https://${host}`)).statusCode, 200);
  });

  test('per-form allowed domains', async () => {
    const meta = `meta-${run}.example`;
    const file = `file-${run}.example`;
    const unknown = await call('PUT', `/api/forms/${formId}`, { ...baseForm, fields: fieldDefs, allowedHosts: ['not-mine.example'] });
    assert.equal(unknown.statusCode, 400);

    const res = await call('PUT', `/api/forms/${formId}`, { ...baseForm, fields: fieldDefs, allowedHosts: [file] });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json().form.allowedHosts, [file]);

    const get = (origin: string) => call('GET', `/api/public/forms/${formKey}`, undefined, { origin });
    assert.equal((await get(`https://${meta}`)).statusCode, 403, 'verified, but not allowed for this form');
    assert.equal((await get(`https://${file}`)).statusCode, 200);

    // Omitting allowedHosts keeps them; [] clears them.
    const keep = await call('PUT', `/api/forms/${formId}`, { ...baseForm, fields: fieldDefs });
    assert.deepEqual(keep.json().form.allowedHosts, [file]);
    const clear = await call('PUT', `/api/forms/${formId}`, { ...baseForm, fields: fieldDefs, allowedHosts: [] });
    assert.deepEqual(clear.json().form.allowedHosts, []);
  });

  test('re-verification revokes after 3 consecutive failures', async () => {
    const host = `file-${run}.example`;
    let domain = await prisma.domain.findUniqueOrThrow({ where: { id: domainIds[host] } });
    for (let i = 1; i <= 3; i++) {
      domain = (await checkAndRecord(domain)).domain;
      assert.equal(domain.failedChecks, i);
      assert.equal(domain.verifiedAt === null, i === 3, `check ${i}`);
    }
    const list = await call('GET', '/api/domains');
    const d = list.json().domains.find((x: { id: string }) => x.id === domainIds[host]);
    assert.equal(d.status, 'revoked');
    assert.match(d.lastError, /revoked/);
    const pub = await call('GET', `/api/public/forms/${formKey}`, undefined, { origin: `https://${host}` });
    assert.equal(pub.statusCode, 403, 'revoked domain can no longer load the form');
  });

  test('webhook URL validation', async () => {
    for (const url of ['ftp://hooks.example.net/x', 'https://localhost/hook', 'https://192.168.0.10/hook', 'nonsense']) {
      const res = await call('POST', '/api/webhooks', { formId, url, events: ['submission.created'] });
      assert.equal(res.statusCode, 400, url);
    }
  });

  test('webhooks are signed, delivered and retried', async () => {
    const hook = 'https://hooks.example.net/in';
    const saved = await call('POST', '/api/webhooks', { formId, url: hook, events: ['submission.created'] });
    assert.equal(saved.statusCode, 201, saved.body);
    const secret: string = saved.json().webhook.secret;
    const webhookId: string = saved.json().webhook.id;
    assert.match(secret, /^whsec_/);

    const received: SafeRequest[] = [];
    mockFetch((req) => {
      if (req.url !== hook) return undefined;
      received.push(req);
      return ok(req.url, 'ok');
    });
    const origin = { origin: 'http://localhost:5173' };
    const sub = await call('POST', `/api/public/forms/${formKey}/submissions`, { full_name: 'Aman', mobile: '9876543210' }, origin);
    assert.equal(sub.statusCode, 201);
    await flushWebhooks();

    assert.equal(received.length, 1);
    const req = received[0]!;
    const [, t, v1] = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(req.headers!['X-FormFlow-Signature']!)!;
    assert.equal(createHmac('sha256', secret).update(`${t}.${req.body}`).digest('hex'), v1, 'HMAC signature verifies');
    const body = JSON.parse(req.body!);
    assert.equal(body.event, 'submission.created');
    assert.equal(body.submission.data.full_name, 'Aman');

    let list = await call('GET', `/api/forms/${formId}/submissions`);
    assert.equal(list.json().items[0].webhookStatus, 'delivered');

    // Failing endpoint: retried up to 6 attempts in total, then marked failed.
    let attempts = 0;
    mockFetch((r) => {
      attempts++;
      return ok(r.url, 'boom', 500);
    });
    await call('POST', `/api/public/forms/${formKey}/submissions`, { full_name: 'Neha', mobile: '9876500000' }, origin);
    await flushWebhooks();
    assert.equal(attempts, 6);
    list = await call('GET', `/api/forms/${formId}/submissions`);
    assert.equal(list.json().items[0].webhookStatus, 'failed');
    assert.match(list.json().items[0].webhookError, /HTTP 500/);

    mockFetch((r) => ok(r.url, 'ok'));
    const testRes = await call('POST', `/api/webhooks/${webhookId}/test`);
    assert.equal(testRes.json().delivery.status, 'success');
    assert.equal(testRes.json().delivery.responseStatus, 200);

    const rotated = await call('POST', `/api/webhooks/${webhookId}/rotate-secret`);
    assert.notEqual(rotated.json().webhook.secret, secret);
  });

  test('views are counted', async () => {
    const before = (await call('GET', `/api/forms/${formId}`)).json().form.viewCount;
    await call('GET', `/api/public/forms/${formKey}`, undefined, { origin: 'http://localhost:5173' });
    await call('GET', `/api/public/forms/${formKey}`, undefined, { origin: 'https://evil.example.org' }); // rejected: not counted
    const afterCount = (await call('GET', `/api/forms/${formId}`)).json().form.viewCount;
    assert.equal(afterCount, before + 1);
  });

  test('search and delete responses', async () => {
    const found = await call('GET', `/api/forms/${formId}/submissions?q=ABCDE1234F`);
    assert.equal(found.json().total, 1);
    assert.equal((await call('GET', `/api/forms/${formId}/submissions?q=zzz-nothing`)).json().total, 0);

    const sid = found.json().items[0].id;
    assert.equal((await call('DELETE', `/api/forms/${formId}/submissions/${sid}`)).statusCode, 204);
    assert.equal((await call('DELETE', `/api/forms/${formId}/submissions/${sid}`)).statusCode, 404);
  });

  test('duplicate form starts paused with a new key and secret', async () => {
    const src = (await call('GET', `/api/forms/${formId}`)).json().form;
    const res = await call('POST', `/api/forms/${formId}/duplicate`);
    assert.equal(res.statusCode, 201);
    const copy = res.json().form;
    assert.equal(copy.name, 'Rules form (copy)');
    assert.equal(copy.isActive, false);
    assert.notEqual(copy.publicKey, src.publicKey);
    assert.deepEqual(copy.fields, src.fields);
    const [srcHook] = (await call('GET', `/api/webhooks?formId=${formId}`)).json().webhooks;
    const [copyHook] = (await call('GET', `/api/webhooks?formId=${copy.id}`)).json().webhooks;
    assert.equal(copyHook.url, srcHook.url);
    assert.equal(copyHook.isActive, false, 'copied webhooks start switched off');
    assert.notEqual(copyHook.secret, srcHook.secret);
  });
});
