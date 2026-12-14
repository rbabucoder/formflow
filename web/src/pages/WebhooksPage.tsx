import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, errorMessage } from '../api';
import { useAuth } from '../auth';
import { timeAgo, webhookState } from '../components/WebhooksPanel';
import type { DeliveryDetail, DeliveryPage, DeliveryStatus, Form, Webhook, WebhookDelivery } from '../types';

const STATUS_TABS: { key: '' | DeliveryStatus; label: string }[] = [
  { key: '', label: 'All' },
  { key: 'success', label: 'Delivered' },
  { key: 'failed', label: 'Failed' },
  { key: 'retrying', label: 'Retrying' },
  { key: 'pending', label: 'Queued' },
];
const STATUS_BADGE: Record<DeliveryStatus, string> = { success: 'badge-green', failed: 'badge-red', retrying: 'badge-amber', pending: 'badge-gray' };
const STATUS_LABEL: Record<DeliveryStatus, string> = { success: 'Delivered', failed: 'Failed', retrying: 'Retrying', pending: 'Queued' };
const EVENT_LABEL: Record<string, string> = { 'submission.created': 'New response', 'submission.deleted': 'Response deleted', ping: 'Test' };
const RANGES: Record<string, number> = { today: 0, '7d': 6, '30d': 29 };
const PAGE_SIZES = [10, 25, 50, 100];

function pageList(cur: number, total: number): (number | '…')[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const out: (number | '…')[] = [1];
  const lo = Math.max(2, cur - 1);
  const hi = Math.min(total - 1, cur + 1);
  if (lo > 2) out.push('…');
  for (let i = lo; i <= hi; i++) out.push(i);
  if (hi < total - 1) out.push('…');
  out.push(total);
  return out;
}

const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

export function WebhooksPage() {
  const { can } = useAuth();
  const canManage = can('webhooks.manage');
  // The delivery detail shows the lead's data, so it also needs permission to view responses.
  const canOpen = can('responses.view');
  const [params, setParams] = useSearchParams();
  const formId = params.get('form') ?? '';
  const webhookId = params.get('webhook') ?? '';
  const status = (params.get('status') ?? '') as '' | DeliveryStatus;
  const event = params.get('event') ?? '';
  const range = params.get('range') ?? '';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const size = PAGE_SIZES.includes(Number(params.get('size'))) ? Number(params.get('size')) : 25;

  const update = useCallback(
    (patch: Record<string, string | null>, keepPage = false) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (!v) next.delete(k);
            else next.set(k, v);
          }
          if (!keepPage) next.delete('page');
          return next;
        },
        { replace: !keepPage },
      ),
    [setParams],
  );

  const [forms, setForms] = useState<Form[]>([]);
  const [hooks, setHooks] = useState<Webhook[]>([]);
  const [data, setData] = useState<DeliveryPage | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tick, setTick] = useState(0);
  const [detailId, setDetailId] = useState<string | null>(null);

  useEffect(() => {
    api
      .listForms()
      .then((r) => setForms(r.forms))
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    api
      .listWebhooks()
      .then((r) => setHooks(r.webhooks))
      .catch((e) => setError(errorMessage(e)));
  }, [tick]);

  const from = useMemo(() => {
    const days = RANGES[range];
    if (days === undefined) return undefined;
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - days);
    return d.toISOString();
  }, [range]);

  useEffect(() => {
    let cancelled = false;
    api
      .listDeliveries({ formId, webhookId, status, event, from, page, pageSize: size })
      .then((r) => {
        if (cancelled) return;
        setData(r);
        setError('');
      })
      .catch((e) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [formId, webhookId, status, event, from, page, size, tick]);

  // Live refresh while deliveries are in flight.
  const inFlight = (data?.counts.pending ?? 0) + (data?.counts.retrying ?? 0) > 0;
  useEffect(() => {
    if (!inFlight) return;
    const t = setInterval(() => setTick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [inFlight]);

  const visibleHooks = hooks.filter((h) => !formId || h.formId === formId);
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const allCount = data ? Object.values(data.counts).reduce((a, b) => a + (b ?? 0), 0) : 0;
  const failedCount = data?.counts.failed ?? 0;

  async function retryFailed() {
    if (!window.confirm(`Resend all failed deliveries${webhookId || formId ? ' matching this filter' : ''}? Only active webhooks are retried (up to 500).`)) return;
    try {
      const r = await api.retryFailed({ formId: formId || undefined, webhookId: webhookId || undefined });
      setNotice(r.queued ? `Queued ${r.queued} deliver${r.queued === 1 ? 'y' : 'ies'} for resending.` : 'Nothing to retry: failed deliveries were already resent, or their webhook is switched off.');
      setTick((n) => n + 1);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="page page-wide">
      <header className="page-head">
        <div>
          <h1>Webhooks</h1>
          <p className="muted">Every request FormFlow sends to your endpoints, with the response, retries and timing.</p>
        </div>
        <div className="head-actions">
          {inFlight && <span className="badge badge-amber live-dot">Live</span>}
          <button className="btn btn-secondary" onClick={() => setTick((n) => n + 1)}>
            Refresh
          </button>
          {canManage && (
            <button className="btn btn-primary" onClick={retryFailed} disabled={!failedCount}>
              Retry all failed{failedCount ? ` (${failedCount})` : ''}
            </button>
          )}
        </div>
      </header>

      {/* ── Endpoints ── */}
      <div className="section-title">Endpoints</div>
      {hooks.length === 0 ? (
        <div className="empty">
          <h3>No webhooks yet</h3>
          <p className="muted">Open a form and add a webhook under Settings → Webhooks.</p>
          <Link className="btn btn-primary" to="/forms">
            Go to forms
          </Link>
        </div>
      ) : (
        <div className="card no-pad scroll-x">
          <table className="table">
            <thead>
              <tr>
                <th>Endpoint</th>
                <th>Form</th>
                <th>Status</th>
                <th className="num">Delivered (7d)</th>
                <th className="num">Failed (7d)</th>
                <th>Last delivery</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {visibleHooks.map((h) => {
                const st = webhookState(h);
                const total = h.stats.success + h.stats.failed;
                return (
                  <tr key={h.id} className={webhookId === h.id ? 'selected' : ''}>
                    <td>
                      <strong>{h.name || 'Webhook'}</strong>
                      <div className="mono small muted break">{h.url}</div>
                    </td>
                    <td className="nowrap">{h.formName}</td>
                    <td>
                      <span className={`badge ${st.cls}`} title={h.disabledReason ?? ''}>
                        {st.label}
                      </span>
                      {h.consecutiveFailures > 0 && h.isActive && <div className="hint">{h.consecutiveFailures} failed in a row</div>}
                    </td>
                    <td className="num">
                      {h.stats.success}
                      {total > 0 && <div className="hint">{Math.round((h.stats.success / total) * 100)}% success</div>}
                    </td>
                    <td className="num">{h.stats.failed}</td>
                    <td className="nowrap muted">{timeAgo(h.lastDeliveryAt)}</td>
                    <td className="actions">
                      <button className="btn btn-ghost btn-sm" onClick={() => update({ webhook: webhookId === h.id ? null : h.id })}>
                        {webhookId === h.id ? 'Show all' : 'Deliveries'}
                      </button>
                      <Link className="btn btn-secondary btn-sm" to={`/forms/${h.formId}#webhooks`}>
                        Configure
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* ── Delivery log ── */}
      <div className="section-title">Delivery log</div>
      <div className="card toolbar">
        <div className="tabs">
          {STATUS_TABS.map((t) => (
            <button key={t.key} className={`tab ${status === t.key ? 'active' : ''}`} onClick={() => update({ status: t.key || null })}>
              {t.label}
              <span className="tab-count">{t.key ? (data?.counts[t.key] ?? 0) : allCount}</span>
            </button>
          ))}
        </div>
        <div className="toolbar-row">
          <select className="input toolbar-sel" value={formId} onChange={(e) => update({ form: e.target.value, webhook: null })} aria-label="Form">
            <option value="">All forms</option>
            {forms.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
          <select className="input toolbar-sel" value={webhookId} onChange={(e) => update({ webhook: e.target.value })} aria-label="Webhook">
            <option value="">All webhooks</option>
            {visibleHooks.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name || new URL(h.url).hostname} ({h.formName})
              </option>
            ))}
          </select>
          <select className="input toolbar-sel" value={event} onChange={(e) => update({ event: e.target.value })} aria-label="Event">
            <option value="">All events</option>
            <option value="submission.created">New response</option>
            <option value="submission.deleted">Response deleted</option>
            <option value="ping">Test</option>
          </select>
          <select className="input toolbar-sel" value={range} onChange={(e) => update({ range: e.target.value })} aria-label="Date range">
            <option value="">Any time</option>
            <option value="today">Today</option>
            <option value="7d">Last 7 days</option>
            <option value="30d">Last 30 days</option>
          </select>
          {(formId || webhookId || event || range || status) && (
            <button className="btn btn-ghost btn-sm" onClick={() => update({ form: null, webhook: null, event: null, range: null, status: null })}>
              Clear filters
            </button>
          )}
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {notice && (
        <div className="alert alert-success dismissible">
          {notice}
          <button className="icon-btn" onClick={() => setNotice('')} aria-label="Dismiss">
            ✕
          </button>
        </div>
      )}

      {data && data.total === 0 ? (
        <div className="empty">
          <h3>No deliveries</h3>
          <p className="muted">{status || event || range || webhookId || formId ? 'Nothing matches these filters.' : 'Deliveries appear here when a form with a webhook gets a response, or when you send a test.'}</p>
        </div>
      ) : (
        <div className="card no-pad scroll-x">
          <table className="table table-hover">
            <thead>
              <tr>
                <th>Time</th>
                <th>Event</th>
                <th>Endpoint</th>
                <th>Status</th>
                <th className="num">HTTP</th>
                <th className="num">Attempts</th>
                <th className="num">Duration</th>
                <th>Next retry</th>
              </tr>
            </thead>
            <tbody>
              {data?.items.map((d) => (
                <tr key={d.id} onClick={canOpen ? () => setDetailId(d.id) : undefined} title={canOpen ? undefined : "Viewing delivery details needs permission to view responses"}>
                  <td className="nowrap muted">{fmt(d.createdAt)}</td>
                  <td className="nowrap">
                    {EVENT_LABEL[d.event] ?? d.event}
                    {d.redeliveryOf && <span className="badge badge-gray small-badge">resend</span>}
                  </td>
                  <td className="cell-clip">
                    <span className="strong">{d.webhookName || 'Webhook'}</span> <span className="mono small muted">{d.webhookUrl}</span>
                  </td>
                  <td>
                    <span className={`badge ${STATUS_BADGE[d.status]}`} title={d.error ?? ''}>
                      {STATUS_LABEL[d.status]}
                    </span>
                    {d.redeliveredAt && <div className="hint">resent</div>}
                  </td>
                  <td className="num mono">{d.responseStatus ?? '—'}</td>
                  <td className="num">
                    {d.attempts}/{d.maxAttempts}
                  </td>
                  <td className="num muted">{d.durationMs != null ? `${d.durationMs} ms` : '—'}</td>
                  <td className="nowrap muted">{d.nextAttemptAt && (d.status === 'retrying' || d.status === 'pending') ? new Date(d.nextAttemptAt).toLocaleTimeString() : '—'}</td>
                </tr>
              ))}
              {!data && (
                <tr>
                  <td colSpan={8} className="center muted">
                    Loading…
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {data && data.total > 0 && (
        <div className="pagination">
          <span className="muted small">
            Showing <strong>{(page - 1) * size + 1}</strong>–<strong>{Math.min(data.total, page * size)}</strong> of <strong>{data.total}</strong>
          </span>
          <div className="pages">
            <button className="btn btn-secondary btn-sm" disabled={page <= 1} onClick={() => update({ page: String(page - 1) }, true)} aria-label="Previous page">
              ‹
            </button>
            {pageList(page, totalPages).map((p, i) =>
              p === '…' ? (
                <span key={`e${i}`} className="muted ellipsis">
                  …
                </span>
              ) : (
                <button key={p} className={`btn btn-sm ${p === page ? 'btn-primary' : 'btn-secondary'}`} onClick={() => update({ page: String(p) }, true)}>
                  {p}
                </button>
              ),
            )}
            <button className="btn btn-secondary btn-sm" disabled={page >= totalPages} onClick={() => update({ page: String(page + 1) }, true)} aria-label="Next page">
              ›
            </button>
          </div>
          <label className="muted small page-size">
            Rows per page{' '}
            <select className="input input-sm" value={size} onChange={(e) => update({ size: e.target.value })}>
              {PAGE_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {detailId && (
        <DeliveryDrawer
          id={detailId}
          canResend={canManage}
          onClose={() => setDetailId(null)}
          onRedelivered={(d) => {
            setNotice('Resend queued. It will appear at the top of the log.');
            setDetailId(d.id);
            setTick((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}

function pretty(body: string | null | undefined, headers?: Record<string, string> | null): string {
  if (!body) return '';
  const type = headers?.['Content-Type'] ?? '';
  try {
    if (type.includes('json') || body.trimStart().startsWith('{') || body.trimStart().startsWith('[')) return JSON.stringify(JSON.parse(body), null, 2);
    if (type.includes('x-www-form-urlencoded')) return [...new URLSearchParams(body)].map(([k, v]) => `${k} = ${v}`).join('\n');
  } catch {
    /* show raw */
  }
  return body;
}

function DeliveryDrawer({ id, canResend, onClose, onRedelivered }: { id: string; canResend: boolean; onClose: () => void; onRedelivered: (d: WebhookDelivery) => void }) {
  const [d, setD] = useState<DeliveryDetail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<'request' | 'response' | 'attempts'>('response');

  useEffect(() => {
    setD(null);
    api
      .getDelivery(id)
      .then((r) => setD(r.delivery))
      .catch((e) => setError(errorMessage(e)));
  }, [id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function resend() {
    if (!d) return;
    setBusy(true);
    try {
      const r = await api.redeliver(d.id);
      onRedelivered(r.delivery);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const inFlight = d && (d.status === 'pending' || d.status === 'retrying');
  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="drawer drawer-wide" role="dialog" aria-modal="true" aria-label="Delivery details" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <div className="muted small">{d ? `${EVENT_LABEL[d.event] ?? d.event} · ${d.webhookName || 'Webhook'}` : 'Loading…'}</div>
            <h2>
              Delivery {d && <span className={`badge ${STATUS_BADGE[d.status]}`}>{STATUS_LABEL[d.status]}</span>}
            </h2>
            {d && <div className="mono small muted break">{d.webhookUrl}</div>}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="drawer-body">
          {error && <div className="alert alert-error">{error}</div>}
          {d && (
            <>
              <dl className="kv">
                <div>
                  <dt>Created</dt>
                  <dd>{fmt(d.createdAt)}</dd>
                </div>
                {d.completedAt && (
                  <div>
                    <dt>Finished</dt>
                    <dd>{fmt(d.completedAt)}</dd>
                  </div>
                )}
                <div>
                  <dt>Attempts</dt>
                  <dd>
                    {d.attempts} of {d.maxAttempts}
                    {inFlight && d.nextAttemptAt && ` · next try ${new Date(d.nextAttemptAt).toLocaleTimeString()}`}
                  </dd>
                </div>
                {d.error && (
                  <div>
                    <dt>Error</dt>
                    <dd className="text-danger">{d.error}</dd>
                  </div>
                )}
                {d.submissionId && (
                  <div>
                    <dt>Response ID</dt>
                    <dd className="mono small">{d.submissionId}</dd>
                  </div>
                )}
                <div>
                  <dt>Delivery ID</dt>
                  <dd className="mono small">{d.id}</dd>
                </div>
                {d.redeliveryOf && (
                  <div>
                    <dt>Resend of</dt>
                    <dd className="mono small">{d.redeliveryOf}</dd>
                  </div>
                )}
              </dl>

              <div className="tabs" style={{ marginTop: 16 }}>
                <button className={`tab ${tab === 'response' ? 'active' : ''}`} onClick={() => setTab('response')}>
                  Response {d.responseStatus != null && <span className="tab-count">{d.responseStatus}</span>}
                </button>
                <button className={`tab ${tab === 'request' ? 'active' : ''}`} onClick={() => setTab('request')}>
                  Request
                </button>
                <button className={`tab ${tab === 'attempts' ? 'active' : ''}`} onClick={() => setTab('attempts')}>
                  Attempts <span className="tab-count">{d.attemptLog.length}</span>
                </button>
              </div>

              {tab === 'response' &&
                (d.attempts === 0 ? (
                  <p className="muted">Not sent yet.</p>
                ) : (
                  <>
                    <p className="small">
                      {d.responseStatus != null ? (
                        <>
                          HTTP <strong>{d.responseStatus}</strong>
                        </>
                      ) : (
                        'No HTTP response'
                      )}
                      {d.durationMs != null && <span className="muted"> · {d.durationMs} ms</span>}
                    </p>
                    {d.responseBody ? <pre className="code code-sm">{pretty(d.responseBody)}</pre> : <p className="muted small">Empty response body.</p>}
                  </>
                ))}

              {tab === 'request' && (
                <>
                  {d.requestHeaders ? (
                    <pre className="code code-sm">{`POST ${d.webhookUrl}\n` + Object.entries(d.requestHeaders).map(([k, v]) => `${k}: ${v}`).join('\n')}</pre>
                  ) : (
                    <p className="muted small">Headers appear after the first attempt.</p>
                  )}
                  <div className="section-title">{d.requestBody ? 'Body (last attempt)' : 'Event payload'}</div>
                  <pre className="code code-sm">{d.requestBody ? pretty(d.requestBody, d.requestHeaders) : JSON.stringify(d.payload, null, 2)}</pre>
                </>
              )}

              {tab === 'attempts' && (
                <ol className="timeline">
                  {d.attemptLog.length === 0 && <li className="muted">No attempts yet.</li>}
                  {d.attemptLog.map((a, i) => (
                    <li key={i} className={a.error ? 'bad' : 'good'}>
                      <div className="strong small">
                        Attempt {i + 1} · {a.status != null ? `HTTP ${a.status}` : 'no response'} · {a.durationMs} ms
                      </div>
                      <div className="muted small">{fmt(a.at)}</div>
                      {a.error && <div className="small text-danger">{a.error}</div>}
                    </li>
                  ))}
                  {inFlight && d.nextAttemptAt && <li className="next muted small">Next attempt scheduled for {fmt(d.nextAttemptAt)}</li>}
                </ol>
              )}
            </>
          )}
        </div>
        <div className="drawer-foot">
          {canResend ? (
            <button className="btn btn-primary" onClick={resend} disabled={!d || busy || Boolean(inFlight)} title={inFlight ? 'Still being retried' : ''}>
              {busy ? 'Queuing…' : 'Resend'}
            </button>
          ) : (
            <span />
          )}
          <button className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </aside>
    </div>
  );
}
