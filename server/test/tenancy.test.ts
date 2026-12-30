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

// Each auth call comes from its own IP so the per-IP sign-in rate limit doesn't interfere.
let ipCounter = 1;
const nextIp = () => `10.20.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
function call(method: Method, url: string, cookie?: string, payload?: object, headers: Record<string, string> = {}) {
  return app.inject({ method, url, payload, remoteAddress: nextIp(), headers: { ...(cookie ? { cookie } : {}), ...headers } });
}

function cookieOf(res: LightMyRequestResponse): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const sid = list.find((c) => c.startsWith('ff_sid=') && !c.startsWith('ff_sid=;'));
  assert.ok(sid, `expected a session cookie, got ${JSON.stringify(raw)} (${res.statusCode} ${res.body})`);
  return sid.split(';')[0]!;
}

type FormLike = { name: string; fields: unknown[]; submitLabel: string; successMessage: string; isActive: boolean };
const formPayload = (f: FormLike, patch: Partial<FormLike> = {}) => ({ name: f.name, fields: f.fields, submitLabel: f.submitLabel, successMessage: f.successMessage, isActive: f.isActive, ...patch });

const email = (name: string) => `${name}-${run}@example.com`;

async function signup(name: string, company = `${name} Co`) {
  const res = await call('POST', '/api/auth/register', undefined, { name, email: email(name), password: PASSWORD, company });
  assert.equal(res.statusCode, 201, res.body);
  return cookieOf(res);
}

async function login(addr: string, password = PASSWORD) {
  return call('POST', '/api/auth/login', undefined, { email: addr, password });
}

/** Last link of a given kind emailed to an address (tokens are only ever delivered by email). */
async function linkFor(to: string, kind: 'invite' | 'reset-password' | 'verify-email'): Promise<string> {
  await flushBackground();
  const m = [...mails].reverse().find((x) => x.to.includes(to) && x.text.includes(`/${kind}/`));
  assert.ok(m, `no ${kind} email for ${to}`);
  return new RegExp(`/${kind}/([A-Za-z0-9_-]+)`).exec(m.text)![1]!;
}

async function roles(cookie: string) {
  const res = await call('GET', '/api/company/roles', cookie);
  assert.equal(res.statusCode, 200, res.body);
  return res.json().items as { id: string; name: string; isOwner: boolean; permissions: string[] }[];
}

/** Invites someone to the inviter's company and has them accept as a new account. Returns their session cookie. */
async function addMember(ownerCookie: string, name: string, roleName: string) {
  const role = (await roles(ownerCookie)).find((r) => r.name === roleName)!;
  const inv = await call('POST', '/api/company/invites', ownerCookie, { email: email(name), roleId: role.id });
  assert.equal(inv.statusCode, 201, inv.body);
  const token = await linkFor(email(name), 'invite');
  const res = await call('POST', `/api/auth/invites/${token}/accept`, undefined, { name, password: PASSWORD });
  assert.equal(res.statusCode, 200, res.body);
  return cookieOf(res);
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

describe('companies and tenant isolation', () => {
  let a = '';
  let b = '';
  let formA = '';

  test('sign-up creates a company, makes you its owner, with default roles', async () => {
    a = await signup('alpha', 'Alpha University');
    b = await signup('beta', 'Beta College');
    const me = (await call('GET', '/api/auth/me', a)).json();
    assert.equal(me.org.name, 'Alpha University');
    assert.equal(me.role.isOwner, true);
    assert.ok(me.permissions.includes('roles.manage'));
    assert.equal(me.user.emailVerified, false);
    assert.deepEqual((await roles(a)).map((r) => r.name), ['Owner', 'Admin', 'Editor', 'Viewer']);
  });

  test('weak and common passwords are rejected', async () => {
    for (const password of ['short', 'password123', `${email('weak').split('@')[0]}-xyz`]) {
      const res = await call('POST', '/api/auth/register', undefined, { name: 'Weak', email: email('weak'), password, company: 'Weak Co' });
      assert.equal(res.statusCode, 400, `${password}: ${res.body}`);
    }
  });

  test("one company can't see or touch another company's data", async () => {
    formA = (await call('POST', '/api/forms', a, { name: 'Alpha admissions' })).json().form.id;
    assert.equal((await call('GET', `/api/forms/${formA}`, b)).statusCode, 404);
    const full = (await call('GET', `/api/forms/${formA}`, a)).json().form;
    assert.equal((await call('PUT', `/api/forms/${formA}`, a, formPayload(full))).statusCode, 200, 'payload is valid');
    assert.equal((await call('PUT', `/api/forms/${formA}`, b, formPayload(full))).statusCode, 404);
    assert.equal((await call('DELETE', `/api/forms/${formA}`, b)).statusCode, 404);
    assert.equal((await call('GET', '/api/forms', b)).json().forms.length, 0);
    assert.equal((await call('POST', '/api/responses/query', b, { formId: formA })).statusCode, 404);
    assert.equal((await call('POST', '/api/responses/query', b, {})).json().total, 0);
    assert.equal((await call('POST', '/api/webhooks', b, { formId: formA, url: 'https://example.com/hook', events: ['submission.created'] })).statusCode, 404);
    assert.equal((await call('GET', '/api/company/members', b)).json().items.length, 1);
  });

  test('changes are recorded in the activity log, which only the platform admin can read', async () => {
    assert.equal((await call('GET', '/api/company/audit', a)).statusCode, 404, 'companies have no activity-log API');
    assert.equal((await call('GET', '/api/admin/audit', a)).statusCode, 403, 'company owners are not platform admins');
    const orgA = (await call('GET', '/api/auth/me', a)).json().org.id as string;
    const items = await prisma.auditLog.findMany({ where: { orgId: orgA } });
    assert.ok(items.some((i) => i.action === 'form.created'));
    assert.ok(items.some((i) => i.action === 'company.created'));
    assert.ok(!items.some((i) => i.meta.includes('Beta College')), 'no other company in the log');
  });

  test('only the platform admin can add or verify a company domain', async () => {
    const orgA = (await call('GET', '/api/auth/me', a)).json().org.id as string;
    assert.equal((await call('POST', '/api/domains', a, { hostname: 'alpha.example' })).statusCode, 404, 'no company route to add domains');
    assert.equal((await call('POST', `/api/admin/companies/${orgA}/domains`, a, { hostname: 'alpha.example' })).statusCode, 403, 'the owner is not a platform admin');
    assert.equal((await call('GET', '/api/domains', a)).statusCode, 200, 'the company can still see its domains');
  });
});

describe('roles and permissions', () => {
  let owner = '';
  let viewer = '';
  let admin = '';
  let formId = '';

  before(async () => {
    owner = await signup('gamma', 'Gamma Institute');
    formId = (await call('POST', '/api/forms', owner, { name: 'Gamma form' })).json().form.id;
    const hook = await call('POST', '/api/webhooks', owner, { formId, url: 'https://crm.example.com/hook', events: ['submission.created'], headers: [{ name: 'Authorization', value: 'Bearer crm-secret' }] });
    assert.equal(hook.statusCode, 201, hook.body);
  });

  test('invitation: preview, weak password rejected, accept creates a verified account', async () => {
    const viewerRole = (await roles(owner)).find((r) => r.name === 'Viewer')!;
    const inv = await call('POST', '/api/company/invites', owner, { email: email('viewer'), roleId: viewerRole.id });
    assert.equal(inv.statusCode, 201);
    assert.match(inv.json().inviteUrl, /\/invite\//, 'without SMTP the admin gets the link to share');
    const token = await linkFor(email('viewer'), 'invite');

    const preview = (await call('GET', `/api/auth/invites/${token}`)).json();
    assert.equal(preview.company, 'Gamma Institute');
    assert.equal(preview.role, 'Viewer');
    assert.equal(preview.accountExists, false);

    assert.equal((await call('POST', `/api/auth/invites/${token}/accept`, undefined, { name: 'Viewer', password: 'abc' })).statusCode, 400);
    const ok = await call('POST', `/api/auth/invites/${token}/accept`, undefined, { name: 'Viewer', password: PASSWORD });
    assert.equal(ok.statusCode, 200, ok.body);
    viewer = cookieOf(ok);
    const me = (await call('GET', '/api/auth/me', viewer)).json();
    assert.equal(me.org.name, 'Gamma Institute');
    assert.equal(me.role.name, 'Viewer');
    assert.equal(me.user.emailVerified, true);
    assert.equal((await call('GET', `/api/auth/invites/${token}`)).statusCode, 404, 'invites work once');
  });

  test('the server enforces permissions, not just the UI', async () => {
    assert.equal((await call('GET', '/api/forms', viewer)).statusCode, 200);
    assert.equal((await call('GET', `/api/forms/${formId}`, viewer)).statusCode, 200);
    assert.equal((await call('POST', '/api/responses/query', viewer, {})).statusCode, 200);
    const denied: [Method, string, object?][] = [
      ['POST', '/api/forms', {}],
      ['PUT', `/api/forms/${formId}`, { name: 'x', fields: [] }],
      ['DELETE', `/api/forms/${formId}`],
      ['POST', '/api/responses/export', { query: {} }],
      ['POST', '/api/responses/bulk-delete', { ids: ['x'] }],
      ['GET', '/api/webhooks'],
      ['GET', '/api/domains'],
      ['GET', '/api/company/members'],
      ['POST', '/api/company/invites', { email: 'x@example.com', roleId: 'x' }],
      ['POST', '/api/company/roles', { name: 'x', permissions: ['forms.view'] }],
      ['PATCH', '/api/company', { name: 'Hacked' }],
      ['GET', '/api/admin/stats'],
    ];
    for (const [method, url, body] of denied) {
      const res = await call(method, url, viewer, body);
      assert.equal(res.statusCode, 403, `${method} ${url} -> ${res.statusCode} ${res.body}`);
    }
  });

  test('custom roles: implied permissions, unknown keys rejected, secrets hidden from viewers', async () => {
    const bad = await call('POST', '/api/company/roles', owner, { name: 'Bad', permissions: ['forms.view', 'root.everything'] });
    assert.equal(bad.statusCode, 400);
    const res = await call('POST', '/api/company/roles', owner, { name: 'Counsellor', description: 'Calls leads', permissions: ['responses.export', 'webhooks.view'] });
    assert.equal(res.statusCode, 201, res.body);
    assert.deepEqual(res.json().permissions, ['forms.view', 'responses.view', 'responses.export', 'webhooks.view']);
    assert.equal((await call('POST', '/api/company/roles', owner, { name: 'counsellor', permissions: ['forms.view'] })).statusCode, 201, 'names are case-sensitive');
    assert.equal((await call('POST', '/api/company/roles', owner, { name: 'Counsellor', permissions: ['forms.view'] })).statusCode, 409);

    const counsellor = await addMember(owner, 'counsellor', 'Counsellor');
    assert.equal((await call('POST', '/api/responses/export', counsellor, { query: {} })).statusCode, 200);
    const hooks = (await call('GET', '/api/webhooks', counsellor)).json().webhooks;
    assert.equal(hooks.length, 1);
    assert.ok(!hooks[0].secret.includes(hooks[0].id) && hooks[0].secret.includes('•'), 'signing secret masked');
    assert.equal(hooks[0].headers[0].value, '••••••', 'custom header values masked');
    const full = (await call('GET', '/api/webhooks', owner)).json().webhooks[0];
    assert.equal(full.headers[0].value, 'Bearer crm-secret');
  });

  test('no privilege escalation: you can only grant what you have', async () => {
    admin = await addMember(owner, 'admin', 'Admin');
    const all = await roles(owner);
    const ownerRole = all.find((r) => r.isOwner)!;
    const adminRole = all.find((r) => r.name === 'Admin')!;

    // Admin can manage the team but not roles.
    assert.equal((await call('POST', '/api/company/roles', admin, { name: 'Sneaky', permissions: ['forms.view'] })).statusCode, 403);
    // ...and can't hand out the Owner role.
    assert.equal((await call('POST', '/api/company/invites', admin, { email: email('evil'), roleId: ownerRole.id })).statusCode, 403);

    // A role that can manage the team but nothing else can't invite people as Admin (more powerful than itself).
    const hr = (await call('POST', '/api/company/roles', owner, { name: 'HR', permissions: ['team.manage'] })).json();
    const hrUser = await addMember(owner, 'hr', 'HR');
    const esc = await call('POST', '/api/company/invites', hrUser, { email: email('evil2'), roleId: adminRole.id });
    assert.equal(esc.statusCode, 403);
    assert.match(esc.json().error, /permissions you don't have/);
    // ...nor promote someone to Admin, nor remove the Admin.
    const members = (await call('GET', '/api/company/members', owner)).json().items as { id: string; user: { email: string } }[];
    const viewerMember = members.find((m) => m.user.email === email('viewer'))!;
    const adminMember = members.find((m) => m.user.email === email('admin'))!;
    assert.equal((await call('PATCH', `/api/company/members/${viewerMember.id}`, hrUser, { roleId: adminRole.id })).statusCode, 403);
    assert.equal((await call('DELETE', `/api/company/members/${adminMember.id}`, hrUser)).statusCode, 403);
    // Not even the Viewer: Viewer can see leads, HR can't, so HR doesn't get to manage them.
    assert.equal((await call('PATCH', `/api/company/members/${viewerMember.id}`, hrUser, { roleId: hr.id })).statusCode, 403);
    // HR can invite at its own level.
    assert.equal((await call('POST', '/api/company/invites', hrUser, { email: email('hr2'), roleId: hr.id })).statusCode, 201);
  });

  test('owner role is locked, last owner protected, roles in use cannot be deleted', async () => {
    const all = await roles(owner);
    const ownerRole = all.find((r) => r.isOwner)!;
    const viewerRole = all.find((r) => r.name === 'Viewer')!;
    assert.equal((await call('PUT', `/api/company/roles/${ownerRole.id}`, owner, { name: 'Owner', permissions: ['forms.view'] })).statusCode, 403);
    assert.equal((await call('DELETE', `/api/company/roles/${ownerRole.id}`, owner)).statusCode, 403);
    assert.equal((await call('DELETE', `/api/company/roles/${viewerRole.id}`, owner)).statusCode, 409);
    assert.equal((await call('POST', '/api/company/leave', owner)).statusCode, 409);
    const me = (await call('GET', '/api/company/members', owner)).json().items.find((m: { isYou: boolean }) => m.isYou);
    assert.equal((await call('PATCH', `/api/company/members/${me.id}`, owner, { roleId: viewerRole.id })).statusCode, 403);
  });

  test('editing a role takes effect immediately for its members', async () => {
    const viewerRole = (await roles(owner)).find((r) => r.name === 'Viewer')!;
    assert.equal((await call('POST', '/api/responses/query', viewer, {})).statusCode, 200);
    const upd = await call('PUT', `/api/company/roles/${viewerRole.id}`, owner, { name: 'Viewer', permissions: ['forms.view'] });
    assert.equal(upd.statusCode, 200, upd.body);
    assert.equal((await call('POST', '/api/responses/query', viewer, {})).statusCode, 403);
  });

  test('a removed member loses access on their next request', async () => {
    const members = (await call('GET', '/api/company/members', owner)).json().items as { id: string; user: { email: string } }[];
    const v = members.find((m) => m.user.email === email('viewer'))!;
    assert.equal((await call('DELETE', `/api/company/members/${v.id}`, owner)).statusCode, 204);
    const res = await call('GET', '/api/forms', viewer);
    assert.equal(res.statusCode, 403);
    assert.match(res.json().error, /not a member/);
    assert.equal((await call('GET', '/api/auth/me', viewer)).json().org, null);
  });
});

describe('several companies per account', () => {
  test('an existing account must sign in to accept, then can switch companies', async () => {
    const one = await signup('delta', 'Delta One');
    const two = await signup('epsilon', 'Epsilon Two');
    const role = (await roles(two)).find((r) => r.name === 'Editor')!;
    await call('POST', '/api/company/invites', two, { email: email('delta'), roleId: role.id });
    const token = await linkFor(email('delta'), 'invite');

    assert.equal((await call('GET', `/api/auth/invites/${token}`)).json().accountExists, true);
    const anon = await call('POST', `/api/auth/invites/${token}/accept`, undefined, { name: 'Hijack', password: PASSWORD });
    assert.equal(anon.statusCode, 401, 'the link alone never signs into an existing account');
    assert.equal(anon.json().details.code, 'SIGN_IN_REQUIRED');
    assert.equal((await call('POST', `/api/auth/invites/${token}/accept`, two)).statusCode, 401, "someone else's session can't accept it");

    assert.equal((await call('POST', `/api/auth/invites/${token}/accept`, one)).statusCode, 200);
    let me = (await call('GET', '/api/auth/me', one)).json();
    assert.equal(me.org.name, 'Epsilon Two', 'accepting switches to the new company');
    assert.equal(me.companies.length, 2);
    assert.equal(me.role.name, 'Editor');

    me = (await call('POST', '/api/auth/switch-company', one, { orgId: me.companies.find((c: { name: string }) => c.name === 'Delta One').id })).json();
    assert.equal(me.org.name, 'Delta One');
    assert.equal(me.role.isOwner, true);
    const foreign = (await call('GET', '/api/auth/me', two)).json().org.id;
    const other = await signup('zeta');
    assert.equal((await call('POST', '/api/auth/switch-company', other, { orgId: foreign })).statusCode, 404);
  });
});

describe('account security', () => {
  test('account locks after repeated wrong passwords, even for the right one', async () => {
    await signup('lockme');
    for (let i = 0; i < 4; i++) assert.equal((await login(email('lockme'), 'wrong-password-x')).statusCode, 401);
    assert.equal((await login(email('lockme'), 'wrong-password-x')).statusCode, 429);
    const right = await login(email('lockme'));
    assert.equal(right.statusCode, 429);
    assert.match(right.json().error, /Try again in \d+ minute/);
    await flushBackground();
    assert.ok(mails.some((m) => m.to.includes(email('lockme')) && /locked/i.test(m.subject)));
  });

  test('unknown emails get the same answer as wrong passwords', async () => {
    const res = await login(email('nobody'), 'whatever-password');
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'Invalid email or password');
    const forgot = await call('POST', '/api/auth/forgot-password', undefined, { email: email('nobody') });
    assert.equal(forgot.statusCode, 200);
  });

  test('password reset: single use, signs out everywhere, unlocks the account', async () => {
    const old = await signup('resetme');
    await call('POST', '/api/auth/forgot-password', undefined, { email: email('resetme') });
    const token = await linkFor(email('resetme'), 'reset-password');
    assert.equal((await call('POST', '/api/auth/reset-password', undefined, { token, password: 'password123' })).statusCode, 400);
    const ok = await call('POST', '/api/auth/reset-password', undefined, { token, password: 'a-brand-new-passphrase' });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal((await call('POST', '/api/auth/reset-password', undefined, { token, password: 'another-new-passphrase' })).statusCode, 400);
    assert.equal((await call('GET', '/api/auth/me', old)).statusCode, 401, 'old sessions are signed out');
    assert.equal((await login(email('resetme'))).statusCode, 401);
    assert.equal((await login(email('resetme'), 'a-brand-new-passphrase')).statusCode, 200);
  });

  test('changing the password keeps this session and ends the others', async () => {
    const first = await signup('changeme');
    const second = cookieOf(await login(email('changeme')));
    const wrong = await call('POST', '/api/auth/change-password', first, { currentPassword: 'nope-nope-nope', newPassword: 'fresh-passphrase-1' });
    assert.equal(wrong.statusCode, 400);
    const ok = await call('POST', '/api/auth/change-password', first, { currentPassword: PASSWORD, newPassword: 'fresh-passphrase-1' });
    assert.equal(ok.json().signedOut, 1);
    assert.equal((await call('GET', '/api/auth/me', first)).statusCode, 200);
    assert.equal((await call('GET', '/api/auth/me', second)).statusCode, 401);
  });

  test('sessions can be listed and revoked', async () => {
    const a = await signup('sessions');
    const b = cookieOf(await login(email('sessions')));
    const list = (await call('GET', '/api/auth/sessions', a)).json().items as { id: string; current: boolean }[];
    assert.equal(list.length, 2);
    const other = list.find((s) => !s.current)!;
    assert.equal((await call('DELETE', `/api/auth/sessions/${other.id}`, a)).statusCode, 204);
    assert.equal((await call('GET', '/api/auth/me', b)).statusCode, 401);
  });

  test('email verification link confirms the address once', async () => {
    const c = await signup('verify');
    const token = await linkFor(email('verify'), 'verify-email');
    assert.equal((await call('POST', '/api/auth/verify-email', undefined, { token })).statusCode, 200);
    assert.equal((await call('GET', '/api/auth/me', c)).json().user.emailVerified, true);
    assert.equal((await call('POST', '/api/auth/verify-email', undefined, { token })).statusCode, 400);
  });

  test('cross-site requests to the dashboard API are blocked', async () => {
    const c = await signup('csrf');
    const res = await call('POST', '/api/forms', c, {}, { origin: 'https://evil.example' });
    assert.equal(res.statusCode, 403);
    assert.equal((await call('POST', '/api/forms', c, {}, { origin: 'http://localhost:5173' })).statusCode, 201);
  });
});

describe('platform admin', () => {
  let root = '';
  let ownerCookie = '';
  let companyId = '';

  before(async () => {
    root = await signup('root', 'Root Co');
    await prisma.user.update({ where: { email: email('root') }, data: { isPlatformAdmin: true } });
  });

  test('only platform admins reach the admin API', async () => {
    const someone = await signup('pleb');
    assert.equal((await call('GET', '/api/admin/companies', someone)).statusCode, 403);
    assert.equal((await call('GET', '/api/admin/stats', root)).statusCode, 200);
  });

  test('creates a company and invites its owner', async () => {
    const res = await call('POST', '/api/admin/companies', root, { name: 'Omega University', ownerEmail: email('omega') });
    assert.equal(res.statusCode, 201, res.body);
    companyId = res.json().id;
    const token = await linkFor(email('omega'), 'invite');
    const ok = await call('POST', `/api/auth/invites/${token}/accept`, undefined, { name: 'Omega Owner', password: PASSWORD });
    ownerCookie = cookieOf(ok);
    const me = (await call('GET', '/api/auth/me', ownerCookie)).json();
    assert.equal(me.org.name, 'Omega University');
    assert.equal(me.role.isOwner, true);
    const list = (await call('GET', '/api/admin/companies?q=omega', root)).json();
    assert.equal(list.items[0].owners[0], email('omega'));
  });

  test('admins manage companies but get no access to their forms', async () => {
    const form = (await call('POST', '/api/forms', ownerCookie, { name: 'Omega form' })).json().form;
    assert.equal((await call('GET', `/api/forms/${form.id}`, root)).statusCode, 404);
  });

  test('suspending a company locks members out and stops its forms', async () => {
    const form = (await call('GET', '/api/forms', ownerCookie)).json().forms[0];
    assert.equal((await call('PUT', `/api/forms/${form.id}`, ownerCookie, formPayload(form, { isActive: true }))).statusCode, 200);
    assert.equal((await call('GET', `/api/public/forms/${form.publicKey}`, undefined, undefined, { origin: 'http://localhost:3000' })).statusCode, 200, 'live before suspension');
    assert.equal((await call('PATCH', `/api/admin/companies/${companyId}`, root, { status: 'suspended' })).statusCode, 200);
    const res = await call('GET', '/api/forms', ownerCookie);
    assert.equal(res.statusCode, 403);
    assert.match(res.json().error, /suspended/);
    assert.equal((await call('GET', '/api/auth/me', ownerCookie)).json().suspendedOrg, 'Omega University');
    const pub = await call('GET', `/api/public/forms/${form.publicKey}`, undefined, undefined, { origin: 'http://localhost:3000' });
    assert.equal(pub.statusCode, 404);
    await call('PATCH', `/api/admin/companies/${companyId}`, root, { status: 'active' });
    assert.equal((await call('GET', '/api/forms', ownerCookie)).statusCode, 200);
  });

  test('disabling a user signs them out and blocks sign-in', async () => {
    const victim = await signup('disabled');
    const u = await prisma.user.findUniqueOrThrow({ where: { email: email('disabled') } });
    assert.equal((await call('PATCH', `/api/admin/users/${u.id}`, root, { status: 'disabled' })).statusCode, 200);
    assert.equal((await call('GET', '/api/auth/me', victim)).statusCode, 401);
    assert.equal((await login(email('disabled'))).statusCode, 403);
    const self = await prisma.user.findUniqueOrThrow({ where: { email: email('root') } });
    assert.equal((await call('PATCH', `/api/admin/users/${self.id}`, root, { status: 'disabled' })).statusCode, 403, "can't lock yourself out");
  });

  test('deleting a company needs its exact name and removes everything', async () => {
    assert.equal((await call('DELETE', `/api/admin/companies/${companyId}`, root, { confirm: 'omega' })).statusCode, 400);
    assert.equal((await call('DELETE', `/api/admin/companies/${companyId}`, root, { confirm: 'Omega University' })).statusCode, 204);
    assert.equal(await prisma.form.count({ where: { orgId: companyId } }), 0);
    assert.equal((await call('GET', '/api/auth/me', ownerCookie)).json().org, null);
    const log = (await call('GET', '/api/admin/audit', root)).json();
    assert.ok(log.items.some((i: { action: string }) => i.action === 'admin.company_deleted'));
  });
});
