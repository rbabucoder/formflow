import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, errorMessage } from '../api';
import { useAuth } from '../auth';
import { WEBHOOK_EVENTS, type DeliveryDetail, type FormField, type Webhook, type WebhookInput } from '../types';
import { CopyButton } from './CopyButton';

const MAX_WEBHOOKS = 5;
const RESERVED = /^(host|content-length|content-type|transfer-encoding|connection|keep-alive|upgrade|te|trailer|expect|proxy-.*|x-formflow-.*)$/i;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
const OUT_KEY = /^[A-Za-z0-9_.\-[\]]{1,64}$/;

const EMPTY: WebhookInput = { name: '', url: '', events: ['submission.created'], format: 'json', headers: [], fieldMap: {}, isActive: true };

export function timeAgo(iso: string | null): string {
  if (!iso) return 'never';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

export function webhookState(w: Pick<Webhook, 'isActive' | 'disabledReason'>): { label: string; cls: string } {
  if (w.isActive) return { label: 'Active', cls: 'badge-green' };
  return w.disabledReason ? { label: 'Auto-disabled', cls: 'badge-red' } : { label: 'Paused', cls: 'badge-gray' };
}

/** Client-side mirror of the server rules, so problems show before saving. */
function validate(v: WebhookInput): string[] {
  const out: string[] = [];
  const url = v.url.trim();
  if (!url) out.push('Webhook URL is required');
  else {
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:' && !(import.meta.env.DEV && u.protocol === 'http:')) out.push('Webhook URL must start with https://');
    } catch {
      out.push('Webhook URL is not a valid URL');
    }
  }
  if (!v.events.length) out.push('Choose at least one event');
  const seen = new Set<string>();
  v.headers.forEach((h, i) => {
    const n = h.name.trim();
    if (!n) out.push(`Header ${i + 1}: name is required`);
    else if (!HEADER_NAME.test(n)) out.push(`Header "${n}": invalid name`);
    else if (RESERVED.test(n)) out.push(`Header "${n}" is set by FormFlow and cannot be overridden`);
    else if (seen.has(n.toLowerCase())) out.push(`Duplicate header "${n}"`);
    seen.add(n.toLowerCase());
    if (/[\r\n]/.test(h.value)) out.push(`Header "${n}": value cannot contain line breaks`);
  });
  const keys = new Set<string>();
  for (const [fid, key] of Object.entries(v.fieldMap)) {
    const k = key.trim();
    if (!k) continue;
    if (!OUT_KEY.test(k)) out.push(`Mapping for "${fid}": only letters, numbers, _ . - [ ] allowed`);
    if (keys.has(k)) out.push(`Two fields are mapped to "${k}"`);
    keys.add(k);
  }
  return out;
}

const clean = (v: WebhookInput): WebhookInput => ({
  ...v,
  name: v.name.trim(),
  url: v.url.trim(),
  headers: v.headers.map((h) => ({ name: h.name.trim(), value: h.value })),
  fieldMap: Object.fromEntries(Object.entries(v.fieldMap).map(([k, val]) => [k, val.trim()]).filter(([, val]) => val)),
});

export function WebhooksPanel({ formId, fields }: { formId: string; fields: FormField[] }) {
  const [hooks, setHooks] = useState<Webhook[] | null>(null);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const canManage = useAuth().can('webhooks.manage');
  const [error, setError] = useState('');
  const [tests, setTests] = useState<Record<string, DeliveryDetail | 'busy'>>({});

  const load = () =>
    api
      .listWebhooks(formId)
      .then((r) => setHooks(r.webhooks))
      .catch((e) => setError(errorMessage(e)));
  useEffect(() => {
    void load();
  }, [formId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function test(w: Webhook) {
    setTests((t) => ({ ...t, [w.id]: 'busy' }));
    try {
      const { delivery } = await api.testWebhook(w.id);
      setTests((t) => ({ ...t, [w.id]: delivery }));
      void load();
    } catch (e) {
      setError(errorMessage(e));
      setTests((t) => {
        const { [w.id]: _, ...rest } = t;
        return rest;
      });
    }
  }

  async function remove(w: Webhook) {
    if (!window.confirm(`Delete this webhook?\n${w.url}\n\nIts delivery log is deleted too.`)) return;
    try {
      await api.deleteWebhook(w.id);
      void load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function toggle(w: Webhook) {
    try {
      const { id, formId: _f, formName: _n, secret: _s, disabledReason: _d, consecutiveFailures: _c, lastDeliveryAt: _l, lastSuccessAt: _ls, createdAt: _ca, stats: _st, ...input } = w;
      await api.updateWebhook(id, { ...input, isActive: !w.isActive });
      void load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="card" id="webhooks">
      <div className="card-head">
        <div>
          <h3 className="section-title" style={{ margin: 0 }}>
            Webhooks
          </h3>
          <p className="hint" style={{ margin: '4px 0 0' }}>
            Send every response to your CRM, Google Sheets (Apps Script), Zapier/Make or your own server. Failed deliveries are retried automatically.
          </p>
        </div>
        <div className="head-actions">
          <Link className="btn btn-ghost btn-sm" to={`/webhooks?form=${formId}`}>
            Delivery log
          </Link>
          {canManage && editing !== 'new' && (
            <button className="btn btn-secondary btn-sm" onClick={() => setEditing('new')} disabled={(hooks?.length ?? 0) >= MAX_WEBHOOKS} title={(hooks?.length ?? 0) >= MAX_WEBHOOKS ? `At most ${MAX_WEBHOOKS} webhooks per form` : ''}>
              + Add webhook
            </button>
          )}
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {editing === 'new' && (
        <WebhookEditor
          fields={fields}
          initial={EMPTY}
          onCancel={() => setEditing(null)}
          onSave={async (input) => {
            await api.createWebhook(formId, input);
            setEditing(null);
            void load();
          }}
        />
      )}

      {hooks?.length === 0 && editing !== 'new' && <p className="muted small">No webhooks yet.</p>}

      <div className="hook-list">
        {hooks?.map((w) =>
          editing === w.id ? (
            <WebhookEditor
              key={w.id}
              fields={fields}
              initial={w}
              existing={w}
              onCancel={() => setEditing(null)}
              onSave={async (input) => {
                await api.updateWebhook(w.id, input);
                setEditing(null);
                void load();
              }}
              onSecretRotated={(nw) => setHooks((hs) => hs?.map((h) => (h.id === nw.id ? { ...h, secret: nw.secret } : h)) ?? null)}
            />
          ) : (
            <div key={w.id} className={`hook-row ${w.isActive ? '' : 'is-off'}`}>
              <div className="hook-main">
                <div className="hook-title">
                  <span className={`badge ${webhookState(w).cls}`}>{webhookState(w).label}</span>
                  <strong>{w.name || 'Webhook'}</strong>
                  <span className="badge badge-gray">{w.format === 'json' ? 'JSON' : 'Form data'}</span>
                </div>
                <div className="mono small break">{w.url}</div>
                <div className="hint">
                  {w.events.map((e) => WEBHOOK_EVENTS.find((x) => x.value === e)?.label ?? e).join(' · ')}
                  {w.headers.length > 0 && ` · ${w.headers.length} custom header${w.headers.length === 1 ? '' : 's'}`}
                  {Object.keys(w.fieldMap).length > 0 && ` · ${Object.keys(w.fieldMap).length} mapped field${Object.keys(w.fieldMap).length === 1 ? '' : 's'}`}
                </div>
                {w.disabledReason && <div className="alert alert-error small hook-alert">{w.disabledReason} Fix the endpoint, turn it back on, then retry failed deliveries from the log.</div>}
                <div className="hook-stats small">
                  <span title="Last 7 days">
                    <span className="dot dot-green" /> {w.stats.success} delivered
                  </span>
                  <span>
                    <span className="dot dot-red" /> {w.stats.failed} failed
                  </span>
                  {w.stats.pending > 0 && (
                    <span>
                      <span className="dot dot-amber" /> {w.stats.pending} retrying
                    </span>
                  )}
                  <span className="muted">Last delivery {timeAgo(w.lastDeliveryAt)}</span>
                </div>
                <TestResult result={tests[w.id]} />
              </div>
              <div className="hook-actions">
                {canManage && (
                  <>
                    <button className="btn btn-secondary btn-sm" onClick={() => test(w)} disabled={tests[w.id] === 'busy'}>
                      {tests[w.id] === 'busy' ? 'Sending…' : 'Send test'}
                    </button>
                    <button className="btn btn-secondary btn-sm" onClick={() => setEditing(w.id)}>
                      Edit
                    </button>
                    <button className="btn btn-ghost btn-sm" onClick={() => toggle(w)}>
                      {w.isActive ? 'Pause' : 'Turn on'}
                    </button>
                  </>
                )}
                <Link className="btn btn-ghost btn-sm" to={`/webhooks?webhook=${w.id}`}>
                  Log
                </Link>
                {canManage && (
                  <button className="icon-btn danger" onClick={() => remove(w)} title="Delete webhook" aria-label="Delete webhook">
                    ✕
                  </button>
                )}
              </div>
            </div>
          ),
        )}
      </div>

      <VerifyDocs />
    </div>
  );
}

function TestResult({ result }: { result?: DeliveryDetail | 'busy' }) {
  if (!result || result === 'busy') return null;
  const ok = result.status === 'success';
  return (
    <div className={`alert ${ok ? 'alert-success' : 'alert-error'} small hook-alert`}>
      {ok ? '✓ Test delivered' : '✕ Test failed'}
      {result.responseStatus != null && ` · HTTP ${result.responseStatus}`}
      {result.durationMs != null && ` · ${result.durationMs} ms`}
      {!ok && result.error && ` · ${result.error}`}
      {result.responseBody && <pre className="code code-sm">{result.responseBody.slice(0, 300)}</pre>}
    </div>
  );
}

function WebhookEditor({
  fields,
  initial,
  existing,
  onSave,
  onCancel,
  onSecretRotated,
}: {
  fields: FormField[];
  initial: WebhookInput;
  existing?: Webhook;
  onSave: (v: WebhookInput) => Promise<void>;
  onCancel: () => void;
  onSecretRotated?: (w: Webhook) => void;
}) {
  const [v, setV] = useState<WebhookInput>({
    name: initial.name,
    url: initial.url,
    events: initial.events,
    format: initial.format,
    headers: initial.headers,
    fieldMap: initial.fieldMap,
    isActive: initial.isActive,
  });
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reveal, setReveal] = useState(false);
  const [secret, setSecret] = useState(existing?.secret ?? '');
  const issues = validate(v);
  const set = (patch: Partial<WebhookInput>) => setV((x) => ({ ...x, ...patch }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (issues.length) return;
    setBusy(true);
    setError('');
    try {
      await onSave(clean(v));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function rotate() {
    if (!existing || !window.confirm('Create a new signing secret? Your receiver must be updated, otherwise it will reject deliveries signed with the new secret.')) return;
    try {
      const { webhook } = await api.rotateWebhookSecret(existing.id);
      setSecret(webhook.secret);
      setReveal(true);
      onSecretRotated?.(webhook);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <form className="hook-editor" onSubmit={save} noValidate>
      <div className="field-grid">
        <label className="stack">
          <span className="lbl">Name (optional)</span>
          <input className="input" value={v.name} maxLength={80} placeholder="e.g. Salesforce, LeadSquared, Google Sheet" onChange={(e) => set({ name: e.target.value })} />
        </label>
        <label className="stack">
          <span className="lbl">Endpoint URL</span>
          <input
            className={`input mono ${touched && issues.some((i) => i.startsWith('Webhook URL')) ? 'invalid' : ''}`}
            value={v.url}
            maxLength={2000}
            placeholder="https://your-crm.com/api/leads"
            onChange={(e) => set({ url: e.target.value })}
            autoFocus={!existing}
          />
        </label>
      </div>

      <div className="hook-section">
        <span className="lbl">Events</span>
        {WEBHOOK_EVENTS.map((ev) => (
          <label key={ev.value} className="checkbox-row">
            <input
              type="checkbox"
              checked={v.events.includes(ev.value)}
              onChange={(e) => set({ events: e.target.checked ? [...v.events, ev.value] : v.events.filter((x) => x !== ev.value) })}
            />
            <span>
              {ev.label} <code className="small muted">{ev.value}</code>
              <span className="hint block">{ev.hint}</span>
            </span>
          </label>
        ))}
      </div>

      <div className="hook-section">
        <span className="lbl">Payload format</span>
        <div className="seg">
          <button type="button" className={v.format === 'json' ? 'on' : ''} onClick={() => set({ format: 'json' })}>
            JSON
          </button>
          <button type="button" className={v.format === 'form' ? 'on' : ''} onClick={() => set({ format: 'form' })}>
            Form data
          </button>
        </div>
        <p className="hint">
          {v.format === 'json'
            ? 'application/json: the full event with form, submission, lead source and answers (recommended).'
            : 'application/x-www-form-urlencoded: flat key=value pairs, one per field. Works with PHP $_POST and most older CRMs.'}
        </p>
      </div>

      <details className="hook-section" open={v.headers.length > 0}>
        <summary className="lbl">Custom headers {v.headers.length > 0 && `(${v.headers.length})`}</summary>
        <p className="hint">For example, an API key your CRM needs: Authorization: Bearer …</p>
        {v.headers.map((h, i) => (
          <div key={i} className="header-row">
            <input className="input input-sm mono" placeholder="Header name" value={h.name} maxLength={64} onChange={(e) => set({ headers: v.headers.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} aria-label="Header name" />
            <input className="input input-sm mono" placeholder="Value" value={h.value} maxLength={1000} onChange={(e) => set({ headers: v.headers.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} aria-label="Header value" />
            <button type="button" className="icon-btn danger" onClick={() => set({ headers: v.headers.filter((_, j) => j !== i) })} aria-label="Remove header">
              ✕
            </button>
          </div>
        ))}
        {v.headers.length < 10 && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => set({ headers: [...v.headers, { name: '', value: '' }] })}>
            + Add header
          </button>
        )}
      </details>

      <details className="hook-section" open={Object.keys(v.fieldMap).length > 0}>
        <summary className="lbl">Field mapping {Object.keys(v.fieldMap).length > 0 && `(${Object.keys(v.fieldMap).length})`}</summary>
        <p className="hint">Rename fields to match what your CRM expects. Leave a box empty to send the field id unchanged.</p>
        <div className="map-grid">
          {fields.map((f) => (
            <label key={f.id} className="map-row">
              <span className="small">
                {f.label} <code className="muted">{f.id}</code>
              </span>
              <span className="muted">→</span>
              <input
                className="input input-sm mono"
                placeholder={f.id}
                value={v.fieldMap[f.id] ?? ''}
                maxLength={64}
                onChange={(e) => {
                  const next = { ...v.fieldMap, [f.id]: e.target.value };
                  if (!e.target.value) delete next[f.id];
                  set({ fieldMap: next });
                }}
              />
            </label>
          ))}
        </div>
      </details>

      {existing && (
        <div className="hook-section">
          <span className="lbl">Signing secret</span>
          <div className="inline-form">
            <code className="code code-sm grow">{reveal ? secret : `${secret.slice(0, 10)}${'•'.repeat(24)}`}</code>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setReveal((r) => !r)}>
              {reveal ? 'Hide' : 'Reveal'}
            </button>
            <CopyButton text={secret} />
            <button type="button" className="btn btn-ghost btn-sm" onClick={rotate}>
              Rotate
            </button>
          </div>
        </div>
      )}

      <label className="toggle">
        <input type="checkbox" checked={v.isActive} onChange={(e) => set({ isActive: e.target.checked })} />
        Active
        {existing?.disabledReason && !existing.isActive && <span className="hint">(switching on resets the failure counter)</span>}
      </label>

      {touched && issues.length > 0 && (
        <ul className="field-errors">
          {issues.map((i) => (
            <li key={i}>{i}</li>
          ))}
        </ul>
      )}
      {error && <div className="alert alert-error">{error}</div>}

      <div className="ff-actions">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
          {busy ? 'Saving…' : existing ? 'Save webhook' : 'Create webhook'}
        </button>
      </div>
    </form>
  );
}

const SNIPPETS: Record<string, string> = {
  'Node.js': `const crypto = require('crypto');

// Use the RAW request body (e.g. express.raw({ type: '*/*' })), not parsed JSON.
function verifyFormFlow(rawBody, header, secret) {
  const { t, v1 } = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false; // 5-minute replay window
  const expected = crypto.createHmac('sha256', secret).update(t + '.' + rawBody).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}

// verifyFormFlow(req.body, req.get('X-FormFlow-Signature'), process.env.FORMFLOW_SECRET)`,
  PHP: `<?php
$raw = file_get_contents('php://input');
$header = $_SERVER['HTTP_X_FORMFLOW_SIGNATURE'] ?? '';
parse_str(str_replace(',', '&', $header), $sig); // ['t' => ..., 'v1' => ...]

$expected = hash_hmac('sha256', $sig['t'] . '.' . $raw, getenv('FORMFLOW_SECRET'));
if (abs(time() - (int)$sig['t']) > 300 || !hash_equals($expected, $sig['v1'] ?? '')) {
  http_response_code(401); exit;
}
$event = json_decode($raw, true); // JSON format; for "Form data" use $_POST
http_response_code(200);`,
  Python: `import hmac, hashlib, time

def verify_formflow(raw_body: bytes, header: str, secret: str) -> bool:
    parts = dict(p.split('=', 1) for p in header.split(','))
    if abs(time.time() - int(parts['t'])) > 300:
        return False
    expected = hmac.new(secret.encode(), f"{parts['t']}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, parts['v1'])

# Flask: verify_formflow(request.get_data(), request.headers['X-FormFlow-Signature'], SECRET)`,
};

const EXAMPLE = `{
  "id": "cmx…",                  // delivery id (same as X-FormFlow-Delivery)
  "event": "submission.created",
  "createdAt": "2026-12-12T10:00:00.000Z",
  "form": { "id": "cmx…", "name": "Admission Enquiry 2027" },
  "submission": {
    "id": "cmx…",
    "createdAt": "2026-12-12T09:59:58.000Z",
    "website": "www.example.edu",
    "source": "google / cpc",
    "campaign": "btech-2027",
    "data": { "full_name": "Riya Sharma", "email": "riya@mail.com" },
    "meta": { "utm_source": "google", "utm_medium": "cpc", "pageUrl": "https://…" }
  }
}`;

function VerifyDocs() {
  const [lang, setLang] = useState('Node.js');
  return (
    <details className="hook-docs">
      <summary>Developer guide: payload, headers, retries and signature verification</summary>
      <div className="docs-body small">
        <p>
          <strong>Headers</strong> sent with every request: <code>X-FormFlow-Event</code>, <code>X-FormFlow-Delivery</code> (unique id: use it to ignore duplicates),{' '}
          <code>X-FormFlow-Attempt</code>, <code>X-FormFlow-Signature: t=&lt;unix&gt;,v1=&lt;hmac&gt;</code>.
        </p>
        <p>
          <strong>Retries:</strong> any non-2xx response, timeout (10 s) or network error is retried after 30 s, 2 min, 10 min, 1 h and 6 h (6 attempts). <code>Retry-After</code> is respected for 429/503.
          Respond <code>410 Gone</code> to stop deliveries. After 10 failed deliveries in a row the webhook is switched off and you get an email.
        </p>
        <p>
          <strong>Example JSON payload</strong>
        </p>
        <pre className="code code-sm">{EXAMPLE}</pre>
        <p>
          <strong>Verify the signature</strong>
        </p>
        <div className="tabs tabs-sm">
          {Object.keys(SNIPPETS).map((k) => (
            <button key={k} type="button" className={`tab ${k === lang ? 'active' : ''}`} onClick={() => setLang(k)}>
              {k}
            </button>
          ))}
        </div>
        <div className="code-wrap">
          <pre className="code code-sm">{SNIPPETS[lang]}</pre>
          <CopyButton text={SNIPPETS[lang]!} />
        </div>
      </div>
    </details>
  );
}
