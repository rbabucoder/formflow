import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../src/app.js';
import { config } from '../src/config.js';
import { prisma } from '../src/db.js';
import { checkPow } from '../src/lib/captcha.js';
import { fetcher, FetchError } from '../src/lib/safeFetch.js';

const run = Date.now().toString(36);
const ORIGIN = { origin: 'http://localhost:5173' };
const BITS = 10;
let app: FastifyInstance;
const originalBits = config.CAPTCHA_BITS;

type Method = 'GET' | 'POST' | 'PUT';
const call = (method: Method, url: string, cookie?: string, payload?: object) => app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });

function cookieOf(res: LightMyRequestResponse): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const sid = list.find((c) => c.startsWith('ff_sid=') && !c.startsWith('ff_sid=;'));
  assert.ok(sid, `expected a session cookie (${res.statusCode} ${res.body})`);
  return sid.split(';')[0]!;
}

/** What the widget does in the browser. */
function solve(token: string, bits: number): string {
  for (let n = 0; ; n++) {
    if (createHash('sha256').update(`${token}:${n}`).digest().readUInt32BE(0) >>> (32 - bits) === 0) return String(n);
  }
}

const loadForm = async (key: string) => (await app.inject({ method: 'GET', url: `/api/public/forms/${key}`, headers: ORIGIN })).json();
const post = (key: string, payload: object) => app.inject({ method: 'POST', url: `/api/public/forms/${key}/submissions`, headers: ORIGIN, payload });

before(async () => {
  fetcher.request = async () => {
    throw new FetchError('network disabled in tests');
  };
  config.CAPTCHA_BITS = BITS;
  app = await buildApp();
  await app.ready();
});
after(async () => {
  config.CAPTCHA_BITS = originalBits;
  await app.close();
});

describe('captcha', () => {
  test('answers are checked with one hash', () => {
    const token = 'abc.def.ghi';
    const answer = solve(token, 12);
    assert.equal(checkPow(token, answer, 12), true);
    assert.equal(checkPow(token, Number(answer), 12), true, 'numbers are accepted too');
    assert.equal(checkPow('other.token.x', answer, 12) && checkPow('third.token.y', answer, 12), false);
    assert.equal(checkPow(token, undefined, 12), false);
    assert.equal(checkPow(token, '12a', 12), false);
    assert.equal(checkPow(token, '1'.repeat(13), 12), false, 'answers are at most 12 digits');
    assert.equal(checkPow(token, undefined, 0), true, '0 bits means off');
  });

  let owner = '';
  let formId = '';
  let formKey = '';

  test('new forms have the captcha on, and the widget gets a challenge', async () => {
    const reg = await call('POST', '/api/auth/register', undefined, { name: 'Cap Owner', email: `cap-${run}@example.com`, password: 'supersecret1', company: 'Cap Co' });
    assert.equal(reg.statusCode, 201, reg.body);
    owner = cookieOf(reg);
    const created = await call('POST', '/api/forms', owner, {});
    assert.equal(created.statusCode, 201, created.body);
    formId = created.json().form.id;
    formKey = created.json().form.publicKey;
    assert.equal(created.json().form.captcha, true);

    const put = await call('PUT', `/api/forms/${formId}`, owner, {
      name: 'Enquiry',
      submitLabel: 'Send',
      successMessage: 'Thanks',
      isActive: true,
      fields: [
        { id: 'full_name', label: 'Full name', type: 'text', required: true },
        { id: 'email', label: 'Email', type: 'email', required: true },
      ],
    });
    assert.equal(put.statusCode, 200, put.body);
    assert.equal(put.json().form.captcha, true, 'saving without the setting keeps it');

    const form = await loadForm(formKey);
    assert.deepEqual(form.captcha, { bits: BITS, style: 'checkbox', label: "I'm not a robot" });
    assert.match(form.token, /^\d+\.[\w-]+\.[\w-]+$/);
    assert.notEqual(form.token, (await loadForm(formKey)).token, 'every load gets its own token');
  });

  test('submissions need a solved challenge', async () => {
    const { token } = await loadForm(formKey);
    const data = { full_name: 'Riya', email: 'riya@example.com', _t: token };

    const none = await post(formKey, data);
    assert.equal(none.statusCode, 400);
    assert.equal(none.json().details.code, 'captcha_failed');

    let wrong = 0;
    while (checkPow(token, String(wrong), BITS)) wrong++;
    assert.equal((await post(formKey, { ...data, _pow: String(wrong) })).json().details.code, 'captcha_failed');

    const ok = await post(formKey, { ...data, _pow: solve(token, BITS) });
    assert.equal(ok.statusCode, 201, ok.body);
  });

  test('a solved token works once; a fixable error gives it back', async () => {
    const { token } = await loadForm(formKey);
    const _pow = solve(token, BITS);

    const invalid = await post(formKey, { full_name: 'Aman', email: 'not-an-email', _t: token, _pow });
    assert.equal(invalid.statusCode, 400);
    assert.ok(invalid.json().details.fields.email, 'a field error, not a captcha error');

    const fixed = await post(formKey, { full_name: 'Aman', email: 'aman@example.com', _t: token, _pow });
    assert.equal(fixed.statusCode, 201, fixed.body);

    const replay = await post(formKey, { full_name: 'Bot', email: 'bot@example.com', _t: token, _pow });
    assert.equal(replay.statusCode, 400);
    assert.equal(replay.json().details.code, 'form_expired', 'the widget reloads and solves again on this code');

    const list = await call('GET', `/api/forms/${formId}/submissions`, owner);
    assert.equal(list.json().total, 2);
  });

  test('parallel replays of one token store one submission', async () => {
    const { token } = await loadForm(formKey);
    const _pow = solve(token, BITS);
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) => post(formKey, { full_name: `Par ${i}`, email: `par${i}@example.com`, _t: token, _pow })),
    );
    assert.deepEqual(results.map((r) => r.statusCode).sort(), [201, 400, 400, 400, 400]);
  });

  test('tick box text can be changed, or the captcha made invisible', async () => {
    const base = {
      name: 'Enquiry',
      submitLabel: 'Send',
      successMessage: 'Thanks',
      isActive: true,
      fields: [
        { id: 'full_name', label: 'Full name', type: 'text', required: true },
        { id: 'email', label: 'Email', type: 'email', required: true },
      ],
    };
    const custom = await call('PUT', `/api/forms/${formId}`, owner, { ...base, captchaLabel: '  Main insaan hoon  ' });
    assert.equal(custom.statusCode, 200, custom.body);
    assert.equal(custom.json().form.captchaLabel, 'Main insaan hoon');
    assert.deepEqual((await loadForm(formKey)).captcha, { bits: BITS, style: 'checkbox', label: 'Main insaan hoon' });

    assert.equal((await call('PUT', `/api/forms/${formId}`, owner, { ...base, captchaLabel: 'x'.repeat(61) })).statusCode, 400);
    assert.equal((await call('PUT', `/api/forms/${formId}`, owner, { ...base, captchaLabel: '   ' })).statusCode, 400);
    assert.equal((await call('PUT', `/api/forms/${formId}`, owner, { ...base, captchaStyle: 'puzzle' })).statusCode, 400);

    const invisible = await call('PUT', `/api/forms/${formId}`, owner, { ...base, captchaStyle: 'invisible' });
    assert.equal(invisible.statusCode, 200, invisible.body);
    const form = await loadForm(formKey);
    assert.deepEqual(form.captcha, { bits: BITS, style: 'invisible' }, 'no tick box text for the invisible style');
    // Invisible still needs the proof of work.
    assert.equal((await post(formKey, { full_name: 'Inv', email: 'inv@example.com', _t: form.token })).json().details.code, 'captcha_failed');
    assert.equal((await post(formKey, { full_name: 'Inv', email: 'inv@example.com', _t: form.token, _pow: solve(form.token, BITS) })).statusCode, 201);

    const logs = await prisma.auditLog.findMany({ where: { targetId: formId, action: 'form.updated' } });
    assert.ok(logs.some((l) => JSON.parse(l.meta).captchaStyle === 'invisible'), 'style changes are logged');
    const back = await call('PUT', `/api/forms/${formId}`, owner, { ...base, captchaStyle: 'checkbox' });
    assert.equal(back.json().form.captchaLabel, 'Main insaan hoon', 'the text is kept while invisible');
  });

  test('the captcha can be switched off per form', async () => {
    const put = await call('PUT', `/api/forms/${formId}`, owner, {
      name: 'Enquiry',
      submitLabel: 'Send',
      successMessage: 'Thanks',
      isActive: true,
      captcha: false,
      fields: [
        { id: 'full_name', label: 'Full name', type: 'text', required: true },
        { id: 'email', label: 'Email', type: 'email', required: true },
      ],
    });
    assert.equal(put.statusCode, 200, put.body);
    assert.equal(put.json().form.captcha, false);

    const form = await loadForm(formKey);
    assert.equal(form.captcha, null);
    const res = await post(formKey, { full_name: 'No Cap', email: 'nocap@example.com', _t: form.token });
    assert.equal(res.statusCode, 201, res.body);

    const copy = await call('POST', `/api/forms/${formId}/duplicate`, owner);
    assert.equal(copy.json().form.captcha, false, 'a copy keeps the setting');
    assert.equal(copy.json().form.captchaLabel, 'Main insaan hoon');

    const logs = await prisma.auditLog.findMany({ where: { targetId: formId, action: 'form.updated' } });
    assert.ok(logs.some((l) => JSON.parse(l.meta).captcha === 'off'), 'turning it off is logged');
  });

  test('CAPTCHA_BITS=0 switches it off everywhere', async () => {
    config.CAPTCHA_BITS = 0;
    try {
      const put = await call('PUT', `/api/forms/${formId}`, owner, {
        name: 'Enquiry',
        submitLabel: 'Send',
        successMessage: 'Thanks',
        isActive: true,
        captcha: true,
        fields: [
          { id: 'full_name', label: 'Full name', type: 'text', required: true },
          { id: 'email', label: 'Email', type: 'email', required: true },
        ],
      });
      assert.equal(put.statusCode, 200);
      const form = await loadForm(formKey);
      assert.equal(form.captcha, null);
      assert.equal((await post(formKey, { full_name: 'Zero', email: 'zero@example.com', _t: form.token })).statusCode, 201);
    } finally {
      config.CAPTCHA_BITS = BITS;
    }
  });
});
