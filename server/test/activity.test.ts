import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../src/app.js';
import { prisma } from '../src/db.js';
import { flushBackground } from '../src/lib/background.js';
import { mailer, type MailMessage } from '../src/lib/notify.js';
import { fetcher, FetchError } from '../src/lib/safeFetch.js';

let app: FastifyInstance;
const run = Date.now().toString(36);
const mails: MailMessage[] = [];
const PASSWORD = 'correct-horse-battery';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

let ipCounter = 1;
const nextIp = () => `10.30.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
function call(method: Method, url: string, cookie?: string, payload?: object) {
  return app.inject({ method, url, payload, remoteAddress: nextIp(), headers: { 'user-agent': UA, ...(cookie ? { cookie } : {}) } });
}

function cookieOf(res: LightMyRequestResponse): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const sid = list.find((c) => c.startsWith('ff_sid=') && !c.startsWith('ff_sid=;'));
  assert.ok(sid, `expected a session cookie (${res.statusCode} ${res.body})`);
  return sid.split(';')[0]!;
}

const email = (name: string) => `${name}-${run}@example.com`;

async function signup(name: string) {
  const res = await call('POST', '/api/auth/register', undefined, { name, email: email(name), password: PASSWORD, company: `${name} Co` });
  assert.equal(res.statusCode, 201, res.body);
  return cookieOf(res);
}

async function addViewer(ownerCookie: string, name: string) {
  const roles = (await call('GET', '/api/company/roles', ownerCookie)).json().items as { id: string; name: string }[];
  const viewer = roles.find((r) => r.name === 'Viewer')!;
  assert.equal((await call('POST', '/api/company/invites', ownerCookie, { email: email(name), roleId: viewer.id })).statusCode, 201);
  await flushBackground();
  const m = [...mails].reverse().find((x) => x.to.includes(email(name)) && x.text.includes('/invite/'));
  const token = /\/invite\/([A-Za-z0-9_-]+)/.exec(m!.text)![1]!;
  const res = await call('POST', `/api/auth/invites/${token}/accept`, undefined, { name, password: PASSWORD });
  assert.equal(res.statusCode, 200, res.body);
  return cookieOf(res);
}

/** Activity entries for one person, newest first. */
const entriesFor = (actorEmail: string) => prisma.auditLog.findMany({ where: { actorEmail }, orderBy: { createdAt: 'desc' } });

/** Entries written by the after-response hook land just after the reply, so wait briefly for them. */
async function waitForEntry(actorEmail: string, action: string) {
  for (let i = 0; i < 50; i++) {
    const found = await prisma.auditLog.findFirst({ where: { actorEmail, action }, orderBy: { createdAt: 'desc' } });
    if (found) return found;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(`no ${action} entry for ${actorEmail}`);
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

describe('activity log records everything', () => {
  let owner = '';

  test('failed sign-ins are recorded, for unknown emails and wrong passwords', async () => {
    owner = await signup('logowner');
    assert.equal((await call('POST', '/api/auth/login', undefined, { email: email('nobody'), password: 'whatever-password' })).statusCode, 401);
    assert.equal((await call('POST', '/api/auth/login', undefined, { email: email('logowner'), password: 'wrong-password-1' })).statusCode, 401);

    const unknown = await entriesFor(email('nobody'));
    assert.equal(unknown[0]?.action, 'auth.login_failed');
    assert.match(unknown[0]!.meta, /unknown email/);

    const wrong = (await entriesFor(email('logowner'))).find((e) => e.action === 'auth.login_failed');
    assert.ok(wrong, 'wrong password not logged');
    assert.match(wrong.meta, /wrong password/);
  });

  test('entries keep the IP and the browser / device', async () => {
    const [latest] = await entriesFor(email('logowner'));
    assert.ok(latest!.ip);
    assert.equal(latest!.userAgent, UA);
  });

  test('a refused action (no permission) is recorded against the company', async () => {
    const viewer = await addViewer(owner, 'logviewer');
    assert.equal((await call('POST', '/api/forms', viewer, { name: 'Not allowed' })).statusCode, 403);
    const denied = await waitForEntry(email('logviewer'), 'access.denied');
    assert.ok(denied.orgId, 'recorded against the company');
    assert.equal(JSON.parse(denied.meta).path, '/api/forms');
  });

  test('viewing responses is recorded, once per 10 minutes rather than per click', async () => {
    const formId = (await call('POST', '/api/forms', owner, { name: 'Logged form' })).json().form.id as string;
    for (let i = 0; i < 3; i++) assert.equal((await call('POST', '/api/responses/query', owner, { formId })).statusCode, 200);
    await waitForEntry(email('logowner'), 'responses.viewed');
    await new Promise((r) => setTimeout(r, 100)); // give any (wrong) duplicate entries time to land too
    const views = (await entriesFor(email('logowner'))).filter((e) => e.action === 'responses.viewed' && e.targetId === formId);
    assert.equal(views.length, 1);
  });

  test('profile changes, company switches and sign-outs are recorded', async () => {
    assert.equal((await call('PATCH', '/api/auth/profile', owner, { name: 'Log Owner Renamed' })).statusCode, 200);
    assert.equal((await call('POST', '/api/auth/logout', owner)).statusCode, 204);
    const actions = (await entriesFor(email('logowner'))).map((e) => e.action);
    assert.ok(actions.includes('auth.profile_updated'));
    assert.ok(actions.includes('auth.logout'));
  });

  test('a password-reset request is recorded without revealing whether the account exists', async () => {
    const res = await call('POST', '/api/auth/forgot-password', undefined, { email: email('ghost') });
    assert.equal(res.statusCode, 200);
    const [entry] = await entriesFor(email('ghost'));
    assert.equal(entry?.action, 'auth.reset_requested');
  });

  test('platform admin log page: categories with counts, and filtering by category', async () => {
    const admin = await signup('logadmin');
    assert.equal((await call('GET', '/api/admin/audit/summary', admin)).statusCode, 403, 'not a platform admin yet');
    await prisma.user.update({ where: { email: email('logadmin') }, data: { isPlatformAdmin: true } });

    const summary = (await call('GET', '/api/admin/audit/summary?scope=all', admin)).json() as { total: number; categories: { key: string; count: number }[] };
    const count = (key: string) => summary.categories.find((c) => c.key === key)!.count;
    assert.deepEqual(
      summary.categories.map((c) => c.key),
      ['accounts', 'security', 'leads', 'forms', 'team', 'domains', 'webhooks', 'admin', 'other'],
    );
    assert.ok(count('security') >= 3, 'failed sign-ins and the refused action are security alerts');
    assert.ok(count('leads') >= 1);
    assert.ok(summary.total >= count('forms'));

    const security = (await call('GET', '/api/admin/audit?scope=all&category=security&pageSize=100', admin)).json().items as { action: string }[];
    assert.ok(security.length > 0);
    assert.ok(security.every((e) => ['auth.login_failed', 'auth.login_blocked', 'auth.locked'].includes(e.action) || e.action.startsWith('access.')));

    const mine = (await call('GET', `/api/admin/audit/summary?scope=all&actor=${encodeURIComponent(email('logviewer'))}`, admin)).json();
    assert.equal(mine.categories.find((c: { key: string }) => c.key === 'leads').count, 0, 'the viewer never opened responses');
    assert.equal((await call('GET', '/api/admin/audit?category=nope', admin)).statusCode, 400);
  });
});
