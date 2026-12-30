import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { flushBackground } from '../src/lib/background.js';
import { mailer } from '../src/lib/notify.js';
import { fetcher, FetchError } from '../src/lib/safeFetch.js';

const run = Date.now().toString(36);
const ORIGIN = { origin: 'http://localhost:5173' };
let app: FastifyInstance;
let cookie = '';
let otherCookie = '';

async function register(name: string) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { name, email: `${name}-${run}@example.com`, password: 'supersecret1' } });
  const raw = res.headers['set-cookie'];
  return String(Array.isArray(raw) ? raw[0] : raw).split(';')[0]!;
}

before(async () => {
  fetcher.request = async () => {
    throw new FetchError('network disabled in tests');
  };
  mailer.send = async () => {};
  app = await buildApp();
  await app.ready();
  cookie = await register('resp');
  otherCookie = await register('resp-other');
});
after(async () => {
  await flushBackground();
  await app.close();
});

const as = (c: string) => (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => app.inject({ method, url, payload, headers: { cookie: c } });
const auth = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => as(cookie)(method, url, payload);
const query = (body: object) => auth('POST', '/api/responses/query', body);

async function submit(key: string, payload: object) {
  const token = (await app.inject({ method: 'GET', url: `/api/public/forms/${key}`, headers: ORIGIN })).json().token;
  const res = await app.inject({ method: 'POST', url: `/api/public/forms/${key}/submissions`, headers: ORIGIN, payload: { ...payload, _t: token } });
  assert.equal(res.statusCode, 201, res.body);
}

async function makeForm(name: string, fields: object[]) {
  const created = (await auth('POST', '/api/forms', {})).json().form;
  const res = await auth('PUT', `/api/forms/${created.id}`, { name, submitLabel: 'Send', successMessage: 'Thanks', isActive: true, fields });
  assert.equal(res.statusCode, 200, res.body);
  return { id: created.id as string, key: created.publicKey as string };
}

describe('responses page API', () => {
  let a: { id: string; key: string };
  let b: { id: string; key: string };

  test('setup: two forms with leads', async () => {
    a = await makeForm('Admissions', [
      { id: 'name', label: 'Name', type: 'text', required: true },
      { id: 'course', label: 'Course', type: 'select', required: true, options: ['BTech', 'MBA', 'BBA'] },
      { id: 'score', label: 'Score', type: 'number', required: false },
      { id: 'note', label: 'Note', type: 'textarea', required: false },
    ]);
    b = await makeForm('Contact', [{ id: 'name', label: 'Name', type: 'text', required: true }]);

    await submit(a.key, { name: 'item 10', course: 'BTech', score: 90, _meta: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'btech-27' } });
    await submit(a.key, { name: 'item 2', course: 'MBA', score: 55, note: 'call me', _meta: { referrer: 'https://www.facebook.com/x' } });
    await submit(a.key, { name: '=HYPERLINK("x")', course: 'BBA' });
    await submit(b.key, { name: 'Zed' });
  });

  test('all forms, default sort newest first, ownership', async () => {
    const res = await query({});
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json();
    assert.equal(body.total, 4);
    assert.equal(body.items[0].formName, 'Contact');
    assert.equal(body.fields, null);
    const other = await as(otherCookie)('POST', '/api/responses/query', {});
    assert.equal(other.json().total, 0, 'other users see nothing');
    const foreign = await as(otherCookie)('POST', '/api/responses/query', { formId: a.id });
    assert.equal(foreign.statusCode, 404);
  });

  test('column filters, search, dates and validation', async () => {
    assert.equal((await query({ formId: a.id, source: 'google / cpc' })).json().total, 1);
    assert.equal((await query({ campaign: 'btech-27' })).json().total, 1);
    assert.equal((await query({ formId: a.id, source: 'facebook.com' })).json().items[0].data.name, 'item 2');
    assert.equal((await query({ website: 'localhost' })).json().total, 4);
    assert.equal((await query({ q: 'call me' })).json().total, 1);
    assert.equal((await query({ webhook: 'none' })).json().total, 4);
    assert.equal((await query({ from: new Date(Date.now() + 60_000).toISOString() })).json().total, 0);
    assert.equal((await query({ from: '2030-01-02T00:00:00Z', to: '2030-01-01T00:00:00Z' })).statusCode, 400);
    assert.equal((await query({ pageSize: 7 })).statusCode, 400);
    assert.equal((await query({ sort: 'data; DROP' })).statusCode, 400);
    assert.equal((await query({ bogus: 1 })).statusCode, 400);
  });

  test('field filters need a form and a real field', async () => {
    assert.equal((await query({ filters: { course: { op: 'in', values: ['MBA'] } } })).statusCode, 400);
    assert.equal((await query({ formId: a.id, filters: { nope: { op: 'empty' } } })).statusCode, 400);
    assert.equal((await query({ formId: a.id, sort: 'field:nope' })).statusCode, 400);

    const f = (filters: object) => query({ formId: a.id, filters }).then((r) => r.json());
    assert.equal((await f({ course: { op: 'in', values: ['MBA', 'BBA'] } })).total, 2);
    assert.equal((await f({ score: { op: 'between', min: 60 } })).total, 1);
    assert.equal((await f({ score: { op: 'between', min: 50, max: 95 } })).total, 2);
    assert.equal((await f({ note: { op: 'empty' } })).total, 2);
    assert.equal((await f({ note: { op: 'notEmpty' } })).total, 1);
    assert.equal((await f({ name: { op: 'contains', value: 'ITEM' } })).total, 2);
    assert.equal((await f({ name: { op: 'contains', value: 'item' }, course: { op: 'in', values: ['BTech'] } })).total, 1);
  });

  test('field sorting is natural, empties last; pagination', async () => {
    const names = (await query({ formId: a.id, sort: 'field:name', dir: 'asc' })).json().items.map((i: { data: { name: string } }) => i.data.name);
    assert.deepEqual(names, ['=HYPERLINK("x")', 'item 2', 'item 10']);
    const scores = (await query({ formId: a.id, sort: 'field:score', dir: 'desc' })).json().items.map((i: { data: { score?: number } }) => i.data.score ?? null);
    assert.deepEqual(scores, [90, 55, null], 'empty sorts last');

    const p1 = (await query({ pageSize: 10, page: 1, sort: 'form', dir: 'asc' })).json();
    assert.equal(p1.items[0].formName, 'Admissions');
    const p2 = (await query({ formId: a.id, pageSize: 10, page: 2 })).json();
    assert.equal(p2.items.length, 0);
    assert.equal(p2.total, 3);
  });

  test('facets', async () => {
    const res = await auth('GET', `/api/responses/facets?formId=${a.id}`);
    assert.equal(res.statusCode, 200);
    const fac = res.json();
    assert.deepEqual(fac.sources.map((s: { value: string }) => s.value).sort(), ['Direct', 'facebook.com', 'google / cpc']);
    assert.deepEqual(fac.campaigns, [{ value: 'btech-27', count: 1 }]);
    assert.equal((await as(otherCookie)('GET', `/api/responses/facets?formId=${a.id}`)).statusCode, 404);
  });

  test('export CSV and JSON', async () => {
    const csv = await auth('POST', '/api/responses/export', { query: { formId: a.id, sort: 'field:name', dir: 'asc' }, format: 'csv' });
    assert.equal(csv.statusCode, 200, csv.body);
    assert.match(String(csv.headers['content-type']), /text\/csv/);
    assert.match(String(csv.headers['content-disposition']), /attachment; filename="admissions-\d{4}-\d{2}-\d{2}\.csv"/);
    const lines = csv.body.replace(/^﻿/, '').split('\r\n');
    assert.equal(lines.length, 4);
    assert.match(lines[0]!, /"Submitted at","Source","Campaign","Website","Lead status","Assigned to","Name","Course","Score","Note"/);
    assert.match(lines[1]!, /"'=HYPERLINK/, 'formula injection neutralized');

    const cols = await auth('POST', '/api/responses/export', { query: { formId: a.id, filters: { course: { op: 'in', values: ['MBA'] } } }, columns: ['course', 'name'] });
    const cl = cols.body.replace(/^﻿/, '').split('\r\n');
    assert.equal(cl.length, 2);
    assert.match(cl[0]!, /"Website","Lead status","Assigned to","Course","Name","Page URL"/);

    const all = await auth('POST', '/api/responses/export', { query: {}, format: 'csv' });
    assert.match(all.body, /"Form"/);
    assert.equal(all.headers['x-export-count'], '4');

    const json = await auth('POST', '/api/responses/export', { query: { formId: a.id, source: 'google / cpc' }, format: 'json' });
    const arr = JSON.parse(json.body);
    assert.equal(arr.length, 1);
    assert.equal(arr[0].data.course, 'BTech');
    assert.equal(arr[0].campaign, 'btech-27');

    const foreign = await as(otherCookie)('POST', '/api/responses/export', { query: {} });
    assert.equal(foreign.body.replace(/^﻿/, '').split('\r\n').length, 1, 'header only');
  });

  test('export selected rows and bulk delete', async () => {
    const ids = (await query({ formId: a.id })).json().items.map((i: { id: string }) => i.id) as string[];
    const sel = await auth('POST', '/api/responses/export', { query: { formId: a.id }, ids: ids.slice(0, 2), format: 'json' });
    assert.equal(JSON.parse(sel.body).length, 2);

    const stolen = await as(otherCookie)('POST', '/api/responses/bulk-delete', { ids });
    assert.equal(stolen.json().deleted, 0, 'cannot delete other users\' responses');
    assert.equal((await auth('POST', '/api/responses/bulk-delete', { ids: [] })).statusCode, 400);

    const del = await auth('POST', '/api/responses/bulk-delete', { ids: ids.slice(0, 2) });
    assert.equal(del.json().deleted, 2);
    assert.equal((await query({ formId: a.id })).json().total, 1);
  });
});
