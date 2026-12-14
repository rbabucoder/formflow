import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, errorMessage } from '../api';
import { useAuth } from '../auth';
import type { Facets, FieldFilter, Form, FormField, ResponseItem, ResponsesQuery, ResponsesResult, WebhookFilter } from '../types';

/* ───────────────────────── helpers ───────────────────────── */

const PAGE_SIZES = [10, 25, 50, 100];
const WEBHOOK_BADGE = { delivered: 'badge-green', pending: 'badge-gray', failed: 'badge-red' } as const;
const OPTION_TYPES = new Set(['select', 'radio', 'checkbox']);
const TEXT_TYPES = new Set(['text', 'email', 'phone', 'textarea']);
const RANGE_LABELS: Record<string, string> = { today: 'Today', '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days', custom: 'Custom range' };

function display(v: unknown): string {
  if (v == null || v === '') return '—';
  if (Array.isArray(v)) return v.length ? v.join(', ') : '—';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v);
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
/** "2026-12-01" → local midnight (or end of day) as an ISO timestamp. */
function localDayIso(day: string, end: boolean): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return undefined;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (end) d.setHours(23, 59, 59, 999);
  return d.toISOString();
}

function dateRange(range: string, from: string, to: string): { from?: string; to?: string } {
  const days = { today: 0, '7d': 6, '30d': 29, '90d': 89 }[range];
  if (days !== undefined) {
    const d = startOfDay(new Date());
    d.setDate(d.getDate() - days);
    return { from: d.toISOString() };
  }
  if (range === 'custom') return { from: localDayIso(from, false), to: localDayIso(to, true) };
  return {};
}

function parseFilters(raw: string | null): Record<string, FieldFilter> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, FieldFilter>) : {};
  } catch {
    return {};
  }
}

function describeFilter(f: FieldFilter): string {
  switch (f.op) {
    case 'contains':
      return `contains "${f.value}"`;
    case 'in':
      return f.values.length > 2 ? `is ${f.values.slice(0, 2).join(', ')} +${f.values.length - 2}` : `is ${f.values.join(' or ')}`;
    case 'between':
      return f.min !== undefined && f.max !== undefined ? `${f.min} – ${f.max}` : f.min !== undefined ? `≥ ${f.min}` : `≤ ${f.max}`;
    case 'empty':
      return 'is empty';
    case 'notEmpty':
      return 'is not empty';
  }
}

/** 1 … 4 5 [6] 7 8 … 20 */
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

const colsKey = (formId: string) => `ff_hidden_cols_${formId}`;
function loadHidden(formId: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(colsKey(formId)) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Closes a popover when clicking outside it or pressing Escape. */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && close();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);
  return ref;
}

/* ───────────────────────── page ───────────────────────── */

export function ResponsesPage() {
  const { can } = useAuth();
  const canExport = can('responses.export');
  const canDelete = can('responses.delete');
  const [params, setParams] = useSearchParams();
  const formId = params.get('form') ?? '';
  const q = params.get('q') ?? '';
  const range = params.get('range') ?? '';
  const fromDay = params.get('from') ?? '';
  const toDay = params.get('to') ?? '';
  const source = params.get('source') ?? '';
  const campaign = params.get('campaign') ?? '';
  const website = params.get('website') ?? '';
  const webhook = (params.get('webhook') ?? '') as WebhookFilter | '';
  const filters = useMemo(() => parseFilters(params.get('f')), [params]);
  const sort = params.get('sort') ?? 'createdAt';
  const dir = params.get('dir') === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const sizeParam = Number(params.get('size'));
  const pageSize = PAGE_SIZES.includes(sizeParam) ? sizeParam : 25;

  /** Updates URL params; any change other than paging returns to page 1. */
  const update = useCallback(
    (patch: Record<string, string | null>, keepPage = false) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v === null || v === '') next.delete(k);
            else next.set(k, v);
          }
          if (!keepPage) next.delete('page');
          return next;
        },
        { replace: keepPage ? false : true },
      );
    },
    [setParams],
  );

  const [forms, setForms] = useState<Form[]>([]);
  const [facets, setFacets] = useState<Facets | null>(null);
  const [result, setResult] = useState<ResponsesResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [detail, setDetail] = useState<ResponseItem | null>(null);
  const [showFieldFilters, setShowFieldFilters] = useState(false);
  const [hidden, setHidden] = useState<string[]>([]);
  const [search, setSearch] = useState(q);

  const form = forms.find((f) => f.id === formId) ?? null;
  const formsById = useMemo(() => new Map(forms.map((f) => [f.id, f])), [forms]);

  useEffect(() => {
    api
      .listForms()
      .then((r) => setForms(r.forms))
      .catch((e) => setError(errorMessage(e)));
  }, []);

  useEffect(() => {
    setHidden(formId ? loadHidden(formId) : []);
  }, [formId]);

  useEffect(() => {
    api
      .responseFacets(formId || undefined)
      .then(setFacets)
      .catch(() => setFacets(null));
  }, [formId, reload]);

  // Debounced search box → URL.
  useEffect(() => setSearch(q), [q]);
  useEffect(() => {
    if (search.trim() === q) return;
    const t = setTimeout(() => update({ q: search.trim() }), 300);
    return () => clearTimeout(t);
  }, [search, q, update]);

  const query: ResponsesQuery = useMemo(() => {
    const { from, to } = dateRange(range, fromDay, toDay);
    const hasFieldStuff = Boolean(formId);
    return {
      formId: formId || undefined,
      q: q || undefined,
      from,
      to,
      source: source || undefined,
      campaign: campaign || undefined,
      website: website || undefined,
      webhook: webhook || undefined,
      filters: hasFieldStuff ? filters : {},
      sort: !hasFieldStuff && sort.startsWith('field:') ? 'createdAt' : sort,
      dir,
      page,
      pageSize,
    };
  }, [formId, q, range, fromDay, toDay, source, campaign, website, webhook, filters, sort, dir, page, pageSize]);
  const queryKey = JSON.stringify({ ...query, page: undefined, pageSize: undefined, sort: undefined, dir: undefined });

  // A different filter set invalidates the selection.
  useEffect(() => setSelected(new Set()), [queryKey]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .queryResponses(query)
      .then((r) => {
        if (cancelled) return;
        setResult(r);
        setError('');
        // Deleted the last rows of the last page → step back.
        const last = Math.max(1, Math.ceil(r.total / r.pageSize));
        if (page > last) update({ page: String(last) }, true);
      })
      .catch((e) => !cancelled && setError(errorMessage(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [query, reload, page, update]);

  const fields: FormField[] = result?.fields ?? form?.fields ?? [];
  const visibleFields = fields.filter((f) => !hidden.includes(f.id));
  const items = result?.items ?? [];
  const total = result?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const showWebhook = Boolean(form?.webhookCount) || items.some((s) => s.webhookStatus) || webhook !== '';
  const activeFieldFilters = Object.keys(filters).length;

  function setSort(key: string) {
    if (sort === key) update({ sort: key, dir: dir === 'asc' ? 'desc' : 'asc' }, true);
    else update({ sort: key, dir: key === 'createdAt' ? 'desc' : 'asc' }, true);
  }

  function toggleHidden(id: string) {
    const next = hidden.includes(id) ? hidden.filter((h) => h !== id) : [...hidden, id];
    if (next.length >= fields.length) return; // keep at least one field visible
    setHidden(next);
    localStorage.setItem(colsKey(formId), JSON.stringify(next));
  }

  async function doExport(format: 'csv' | 'json', onlySelected: boolean, onlyVisible: boolean) {
    setNotice('');
    try {
      const { page: _p, pageSize: _s, ...rest } = query;
      const r = await api.exportResponses({
        query: rest,
        format,
        ids: onlySelected ? [...selected] : undefined,
        columns: onlyVisible && formId ? visibleFields.map((f) => f.id) : undefined,
      });
      setNotice(`Exported ${r.count} response${r.count === 1 ? '' : 's'} as ${format.toUpperCase()}.${r.truncated ? ' Large result: only the first 50,000 rows were scanned.' : ''}`);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function deleteIds(ids: string[]) {
    if (!ids.length) return;
    if (!window.confirm(`Delete ${ids.length} response${ids.length === 1 ? '' : 's'} permanently? This cannot be undone.`)) return;
    try {
      const r = await api.bulkDeleteResponses(ids);
      setNotice(`Deleted ${r.deleted} response${r.deleted === 1 ? '' : 's'}.`);
      setSelected(new Set());
      setDetail(null);
      setReload((n) => n + 1);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function resendWebhooks(ids: string[]) {
    try {
      const r = await api.resendResponsesWebhook(ids);
      setNotice(
        r.queued
          ? `Queued ${r.queued} webhook deliver${r.queued === 1 ? 'y' : 'ies'} for ${r.responses} response${r.responses === 1 ? '' : 's'}. Track them on the Webhooks page.`
          : 'Nothing sent: these forms have no active webhook for new responses.',
      );
      setSelected(new Set());
      setTimeout(() => setReload((n) => n + 1), 1500);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const pageIds = items.map((i) => i.id);
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const someOnPage = pageIds.some((id) => selected.has(id));
  function togglePage() {
    const next = new Set(selected);
    if (allOnPage) pageIds.forEach((id) => next.delete(id));
    else pageIds.slice(0, 500 - next.size).forEach((id) => next.add(id));
    setSelected(next);
  }
  function toggleOne(id: string) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else if (next.size < 500) next.add(id);
    setSelected(next);
  }

  // Active filter chips.
  const chips: { key: string; label: string; clear: () => void }[] = [];
  if (q) chips.push({ key: 'q', label: `Search: "${q}"`, clear: () => update({ q: null }) });
  if (range)
    chips.push({
      key: 'range',
      label: range === 'custom' ? `Date: ${fromDay || '…'} → ${toDay || '…'}` : `Date: ${RANGE_LABELS[range] ?? range}`,
      clear: () => update({ range: null, from: null, to: null }),
    });
  if (source) chips.push({ key: 'source', label: `Source: ${source}`, clear: () => update({ source: null }) });
  if (campaign) chips.push({ key: 'campaign', label: `Campaign: ${campaign}`, clear: () => update({ campaign: null }) });
  if (website) chips.push({ key: 'website', label: `Website: ${website}`, clear: () => update({ website: null }) });
  if (webhook) chips.push({ key: 'webhook', label: `Webhook: ${webhook}`, clear: () => update({ webhook: null }) });
  if (formId)
    for (const [id, f] of Object.entries(filters)) {
      const label = fields.find((x) => x.id === id)?.label ?? id;
      chips.push({
        key: `f:${id}`,
        label: `${label} ${describeFilter(f)}`,
        clear: () => {
          const next = { ...filters };
          delete next[id];
          update({ f: Object.keys(next).length ? JSON.stringify(next) : null });
        },
      });
    }

  const clearAll = () => update({ q: null, range: null, from: null, to: null, source: null, campaign: null, website: null, webhook: null, f: null });
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);

  const SortTh = ({ k, children, className }: { k: string; children: React.ReactNode; className?: string }) => (
    <th className={`sortable ${className ?? ''}`} aria-sort={sort === k ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" onClick={() => setSort(k)}>
        {children}
        <span className={`sort-ind ${sort === k ? 'on' : ''}`}>{sort === k ? (dir === 'asc' ? '▲' : '▼') : '↕'}</span>
      </button>
    </th>
  );

  return (
    <div className="page page-wide">
      <header className="page-head">
        <div>
          <h1>Responses</h1>
          <p className="muted">
            {result ? `${total.toLocaleString()} response${total === 1 ? '' : 's'}${chips.length ? ' matching filters' : ''}` : 'Loading…'}
            {form ? ` · ${form.viewCount.toLocaleString()} views` : ''}
            {form && (
              <>
                {' · '}
                <Link to={`/forms/${form.id}`}>Edit form</Link>
              </>
            )}
          </p>
        </div>
        <div className="head-actions">
          {formId && fields.length > 0 && <ColumnChooser fields={fields} hidden={hidden} onToggle={toggleHidden} />}
          {canExport && <ExportMenu total={total} canLimitColumns={Boolean(formId) && hidden.length > 0} onExport={(fmt, vis) => doExport(fmt, false, vis)} />}
        </div>
      </header>

      {/* ── Toolbar ── */}
      <div className="card toolbar">
        <div className="toolbar-row">
          <select className="input toolbar-form" value={formId} onChange={(e) => update({ form: e.target.value, f: null, sort: sort.startsWith('field:') ? null : sort, source: null, campaign: null, website: null })} aria-label="Form">
            <option value="">All forms</option>
            {forms.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name} ({f.submissionCount ?? 0})
              </option>
            ))}
          </select>
          <input className="input grow" type="search" placeholder="Search in responses…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search responses" />
          <select
            className="input toolbar-sel"
            value={range}
            onChange={(e) => update({ range: e.target.value, ...(e.target.value !== 'custom' ? { from: null, to: null } : {}) })}
            aria-label="Date range"
          >
            <option value="">Any time</option>
            {Object.entries(RANGE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          {range === 'custom' && (
            <span className="date-pair">
              <input className={`input ${fromDay && toDay && fromDay > toDay ? 'invalid' : ''}`} type="date" value={fromDay} max={toDay || undefined} onChange={(e) => update({ from: e.target.value })} aria-label="From date" />
              <span className="muted">→</span>
              <input className={`input ${fromDay && toDay && fromDay > toDay ? 'invalid' : ''}`} type="date" value={toDay} min={fromDay || undefined} onChange={(e) => update({ to: e.target.value })} aria-label="To date" />
            </span>
          )}
        </div>
        <div className="toolbar-row">
          <FacetSelect label="Source" value={source} options={facets?.sources} onChange={(v) => update({ source: v })} />
          <FacetSelect label="Campaign" value={campaign} options={facets?.campaigns} onChange={(v) => update({ campaign: v })} />
          <FacetSelect label="Website" value={website} options={facets?.websites} onChange={(v) => update({ website: v })} />
          <select className="input toolbar-sel" value={webhook} onChange={(e) => update({ webhook: e.target.value })} aria-label="Webhook status">
            <option value="">Webhook: any</option>
            <option value="delivered">Delivered</option>
            <option value="failed">Failed</option>
            <option value="pending">Pending</option>
            <option value="none">No webhook</option>
          </select>
          {formId ? (
            <button type="button" className={`btn btn-sm ${showFieldFilters || activeFieldFilters ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setShowFieldFilters((v) => !v)} aria-expanded={showFieldFilters}>
              Field filters{activeFieldFilters ? ` (${activeFieldFilters})` : ''} {showFieldFilters ? '▴' : '▾'}
            </button>
          ) : (
            <span className="hint">Choose a form to filter and sort by its fields</span>
          )}
        </div>

        {formId && showFieldFilters && (
          <FieldFiltersPanel
            key={formId}
            fields={fields}
            applied={filters}
            onApply={(next) => {
              update({ f: Object.keys(next).length ? JSON.stringify(next) : null });
              setShowFieldFilters(false);
            }}
          />
        )}

        {chips.length > 0 && (
          <div className="chips">
            {chips.map((c) => (
              <span key={c.key} className="chip">
                {c.label}
                <button type="button" onClick={c.clear} aria-label={`Remove filter ${c.label}`}>
                  ✕
                </button>
              </span>
            ))}
            <button type="button" className="btn btn-ghost btn-sm" onClick={clearAll}>
              Clear all
            </button>
          </div>
        )}
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {notice && (
        <div className="alert alert-success dismissible">
          {notice}
          <button type="button" className="icon-btn" onClick={() => setNotice('')} aria-label="Dismiss">
            ✕
          </button>
        </div>
      )}
      {result?.truncated && <div className="alert alert-warn">This result is very large. Field filters and sorting scanned the newest 50,000 responses only. Narrow the date range for complete results.</div>}

      {/* ── Bulk bar ── */}
      {selected.size > 0 && (
        <div className="bulk-bar">
          <strong>{selected.size} selected</strong>
          {selected.size >= 500 && <span className="muted small">(max 500)</span>}
          <span className="grow" />
          {canExport && (
            <>
              <button className="btn btn-secondary btn-sm" onClick={() => doExport('csv', true, hidden.length > 0)}>
                Export CSV
              </button>
              <button className="btn btn-secondary btn-sm" onClick={() => doExport('json', true, hidden.length > 0)}>
                Export JSON
              </button>
            </>
          )}
          {can('webhooks.manage') && forms.some((f) => f.webhookCount > 0) && (
            <button className="btn btn-secondary btn-sm" onClick={() => resendWebhooks([...selected])}>
              Resend to webhooks
            </button>
          )}
          {canDelete && (
            <button className="btn btn-danger btn-sm" onClick={() => deleteIds([...selected])}>
              Delete
            </button>
          )}
          <button className="btn btn-ghost btn-sm" onClick={() => setSelected(new Set())}>
            Clear selection
          </button>
        </div>
      )}

      {/* ── Table ── */}
      {result && total === 0 ? (
        <div className="empty">
          <h3>{chips.length ? 'No responses match these filters' : 'No responses yet'}</h3>
          <p className="muted">{chips.length ? 'Try removing a filter or widening the date range.' : 'Embed a form on your website. Responses will appear here.'}</p>
          {chips.length > 0 && (
            <button className="btn btn-secondary" onClick={clearAll}>
              Clear all filters
            </button>
          )}
        </div>
      ) : (
        <div className={`card no-pad scroll-x ${loading ? 'is-loading' : ''}`}>
          <table className="table table-hover">
            <thead>
              <tr>
                <th className="check-col">
                  <input
                    type="checkbox"
                    checked={allOnPage}
                    ref={(el) => {
                      if (el) el.indeterminate = !allOnPage && someOnPage;
                    }}
                    onChange={togglePage}
                    aria-label="Select all on this page"
                  />
                </th>
                <SortTh k="createdAt">Submitted</SortTh>
                {!formId && <SortTh k="form">Form</SortTh>}
                <SortTh k="source">Source</SortTh>
                {formId ? (
                  visibleFields.map((f) => (
                    <SortTh key={f.id} k={`field:${f.id}`}>
                      {f.label}
                    </SortTh>
                  ))
                ) : (
                  <th>Summary</th>
                )}
                <SortTh k="originHost">Website</SortTh>
                {showWebhook && <th>Webhook</th>}
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((s) => {
                const sf = formsById.get(s.formId)?.fields ?? [];
                return (
                  <tr key={s.id} className={selected.has(s.id) ? 'selected' : ''} onClick={() => setDetail(s)}>
                    <td className="check-col" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggleOne(s.id)} aria-label="Select response" />
                    </td>
                    <td className="nowrap muted" title={new Date(s.createdAt).toLocaleString()}>
                      {new Date(s.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                    </td>
                    {!formId && <td className="nowrap strong">{s.formName}</td>}
                    <td title={[s.campaign && `Campaign: ${s.campaign}`, s.meta.pageUrl && `Page: ${s.meta.pageUrl}`].filter(Boolean).join('\n')}>
                      <span className={`badge ${s.source === 'Direct' ? 'badge-gray' : 'badge-blue'}`}>{s.source}</span>
                    </td>
                    {formId ? (
                      visibleFields.map((f) => (
                        <td key={f.id} className="cell-clip">
                          {display(s.data[f.id])}
                        </td>
                      ))
                    ) : (
                      <td>
                        <div className="summary">
                        {(sf.length ? sf : Object.keys(s.data).map((id) => ({ id, label: id }) as Pick<FormField, 'id' | 'label'>))
                          .filter((f) => s.data[f.id] != null && s.data[f.id] !== '')
                          .slice(0, 3)
                          .map((f) => (
                            <span key={f.id}>
                              <span className="muted">{f.label}:</span> {display(s.data[f.id])}
                            </span>
                          ))}
                        </div>
                      </td>
                    )}
                    <td className="muted nowrap">{s.originHost}</td>
                    {showWebhook && (
                      <td>
                        {s.webhookStatus ? (
                          <span className={`badge ${WEBHOOK_BADGE[s.webhookStatus]}`} title={s.webhookError ?? ''}>
                            {s.webhookStatus}
                          </span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    )}
                    <td className="actions" onClick={(e) => e.stopPropagation()}>
                      <button className="icon-btn" title="View details" onClick={() => setDetail(s)}>
                        ⤢
                      </button>
                      {canDelete && (
                        <button className="icon-btn danger" title="Delete response" onClick={() => deleteIds([s.id])}>
                          ✕
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!result && (
                <tr>
                  <td colSpan={20} className="center muted">
                    Loading…
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ── Pagination ── */}
      {result && total > 0 && (
        <div className="pagination">
          <span className="muted small">
            Showing <strong>{from.toLocaleString()}</strong>–<strong>{to.toLocaleString()}</strong> of <strong>{total.toLocaleString()}</strong>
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
                <button key={p} className={`btn btn-sm ${p === page ? 'btn-primary' : 'btn-secondary'}`} onClick={() => update({ page: String(p) }, true)} aria-current={p === page ? 'page' : undefined}>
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
            <select className="input input-sm" value={pageSize} onChange={(e) => update({ size: e.target.value })}>
              {PAGE_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {detail && <DetailDrawer item={detail} fields={formsById.get(detail.formId)?.fields ?? fields} onClose={() => setDetail(null)} onDelete={canDelete ? () => deleteIds([detail.id]) : undefined} />}
    </div>
  );
}

/* ───────────────────────── sub-components ───────────────────────── */

function FacetSelect({ label, value, options, onChange }: { label: string; value: string; options?: { value: string; count: number }[]; onChange: (v: string) => void }) {
  const list = options ?? [];
  const missing = value && !list.some((o) => o.value === value);
  return (
    <select className="input toolbar-sel" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} disabled={!list.length && !value}>
      <option value="">{label}: any</option>
      {missing && <option value={value}>{value}</option>}
      {list.map((o) => (
        <option key={o.value} value={o.value}>
          {o.value} ({o.count})
        </option>
      ))}
    </select>
  );
}

type Draft = Record<string, { op: FieldFilter['op']; value: string; values: string[]; min: string; max: string }>;

function toDraft(fields: FormField[], applied: Record<string, FieldFilter>): Draft {
  const d: Draft = {};
  for (const f of fields) {
    const a = applied[f.id];
    const defaultOp: FieldFilter['op'] = OPTION_TYPES.has(f.type) ? 'in' : f.type === 'number' || f.type === 'date' ? 'between' : 'contains';
    d[f.id] = {
      op: a?.op ?? defaultOp,
      value: a?.op === 'contains' ? a.value : '',
      values: a?.op === 'in' ? a.values : [],
      min: a?.op === 'between' && a.min !== undefined ? String(a.min) : '',
      max: a?.op === 'between' && a.max !== undefined ? String(a.max) : '',
    };
  }
  return d;
}

function fromDraft(fields: FormField[], draft: Draft): { filters: Record<string, FieldFilter>; errors: Record<string, string> } {
  const filters: Record<string, FieldFilter> = {};
  const errors: Record<string, string> = {};
  for (const f of fields) {
    const d = draft[f.id];
    if (!d) continue;
    if (d.op === 'empty' || d.op === 'notEmpty') filters[f.id] = { op: d.op };
    else if (d.op === 'contains' && d.value.trim()) filters[f.id] = { op: 'contains', value: d.value.trim().slice(0, 200) };
    else if (d.op === 'in' && d.values.length) filters[f.id] = { op: 'in', values: d.values };
    else if (d.op === 'between' && (d.min !== '' || d.max !== '')) {
      if (f.type === 'number') {
        const lo = d.min === '' ? undefined : Number(d.min);
        const hi = d.max === '' ? undefined : Number(d.max);
        if ((lo !== undefined && !Number.isFinite(lo)) || (hi !== undefined && !Number.isFinite(hi))) errors[f.id] = 'Enter valid numbers';
        else if (lo !== undefined && hi !== undefined && lo > hi) errors[f.id] = 'Min must be less than max';
        else filters[f.id] = { op: 'between', ...(lo !== undefined ? { min: lo } : {}), ...(hi !== undefined ? { max: hi } : {}) };
      } else {
        if (d.min && d.max && d.min > d.max) errors[f.id] = '"From" must be before "To"';
        else filters[f.id] = { op: 'between', ...(d.min ? { min: d.min } : {}), ...(d.max ? { max: d.max } : {}) };
      }
    }
  }
  return { filters, errors };
}

function FieldFiltersPanel({ fields, applied, onApply }: { fields: FormField[]; applied: Record<string, FieldFilter>; onApply: (f: Record<string, FieldFilter>) => void }) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(fields, applied));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (id: string, patch: Partial<Draft[string]>) => setDraft((d) => ({ ...d, [id]: { ...d[id]!, ...patch } }));

  function apply(e: React.FormEvent) {
    e.preventDefault();
    const { filters, errors } = fromDraft(fields, draft);
    setErrors(errors);
    if (!Object.keys(errors).length) onApply(filters);
  }

  return (
    <form className="field-filters" onSubmit={apply}>
      <div className="ff-grid">
        {fields.map((f) => {
          const d = draft[f.id]!;
          const blankOps = (
            <>
              <option value="empty">is empty</option>
              <option value="notEmpty">is not empty</option>
            </>
          );
          return (
            <div key={f.id} className={`ff-item ${errors[f.id] ? 'has-error' : ''}`}>
              <div className="ff-head">
                <span className="lbl">{f.label}</span>
                <select className="input input-sm" value={d.op} onChange={(e) => set(f.id, { op: e.target.value as FieldFilter['op'] })} aria-label={`${f.label} condition`}>
                  {OPTION_TYPES.has(f.type) && <option value="in">is any of</option>}
                  {(f.type === 'number' || f.type === 'date') && <option value="between">between</option>}
                  {(TEXT_TYPES.has(f.type) || f.type === 'number') && <option value="contains">contains</option>}
                  {blankOps}
                </select>
              </div>
              {d.op === 'in' && (
                <div className="ff-options">
                  {(f.options ?? []).map((o) => (
                    <label key={o} className="checkbox-row small">
                      <input type="checkbox" checked={d.values.includes(o)} onChange={(e) => set(f.id, { values: e.target.checked ? [...d.values, o] : d.values.filter((v) => v !== o) })} />
                      {o}
                    </label>
                  ))}
                </div>
              )}
              {d.op === 'contains' && <input className="input input-sm" value={d.value} maxLength={200} placeholder="Any text…" onChange={(e) => set(f.id, { value: e.target.value })} />}
              {d.op === 'between' && (
                <div className="ff-range">
                  <input className="input input-sm" type={f.type === 'date' ? 'date' : 'number'} placeholder="Min" value={d.min} onChange={(e) => set(f.id, { min: e.target.value })} aria-label={`${f.label} from`} />
                  <span className="muted">–</span>
                  <input className="input input-sm" type={f.type === 'date' ? 'date' : 'number'} placeholder="Max" value={d.max} onChange={(e) => set(f.id, { max: e.target.value })} aria-label={`${f.label} to`} />
                </div>
              )}
              {errors[f.id] && <p className="field-error-text">{errors[f.id]}</p>}
            </div>
          );
        })}
      </div>
      <div className="ff-actions">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDraft(toDraft(fields, {}))}>
          Reset
        </button>
        <button type="submit" className="btn btn-primary btn-sm">
          Apply filters
        </button>
      </div>
    </form>
  );
}

function ColumnChooser({ fields, hidden, onToggle }: { fields: FormField[]; hidden: string[]; onToggle: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  return (
    <div className="popover-wrap" ref={ref}>
      <button className="btn btn-secondary" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        Columns{hidden.length ? ` (${fields.length - hidden.length}/${fields.length})` : ''} ▾
      </button>
      {open && (
        <div className="popover">
          <div className="popover-title">Show columns</div>
          {fields.map((f) => (
            <label key={f.id} className="checkbox-row small">
              <input type="checkbox" checked={!hidden.includes(f.id)} onChange={() => onToggle(f.id)} disabled={!hidden.includes(f.id) && hidden.length >= fields.length - 1} />
              {f.label}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function ExportMenu({ total, canLimitColumns, onExport }: { total: number; canLimitColumns: boolean; onExport: (fmt: 'csv' | 'json', onlyVisible: boolean) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [onlyVisible, setOnlyVisible] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  const go = async (fmt: 'csv' | 'json') => {
    setBusy(true);
    try {
      await onExport(fmt, canLimitColumns && onlyVisible);
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="popover-wrap" ref={ref}>
      <button className="btn btn-primary" onClick={() => setOpen((v) => !v)} disabled={total === 0 || busy} aria-expanded={open}>
        {busy ? 'Exporting…' : 'Export ▾'}
      </button>
      {open && (
        <div className="popover popover-right">
          <div className="popover-title">Export {total.toLocaleString()} matching response{total === 1 ? '' : 's'}</div>
          <button className="menu-item" onClick={() => go('csv')} disabled={busy}>
            <strong>CSV</strong>
            <span className="muted small">Excel / Google Sheets</span>
          </button>
          <button className="menu-item" onClick={() => go('json')} disabled={busy}>
            <strong>JSON</strong>
            <span className="muted small">For developers / imports</span>
          </button>
          {canLimitColumns && (
            <label className="checkbox-row small menu-foot">
              <input type="checkbox" checked={onlyVisible} onChange={(e) => setOnlyVisible(e.target.checked)} />
              Only visible columns
            </label>
          )}
          <p className="hint menu-foot">Uses your current filters and sort order.</p>
        </div>
      )}
    </div>
  );
}

function DetailDrawer({ item, fields, onClose, onDelete }: { item: ResponseItem; fields: FormField[]; onClose: () => void; onDelete?: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const known = new Set(fields.map((f) => f.id));
  const extra = Object.keys(item.data).filter((k) => !known.has(k)); // fields since removed from the form
  const meta: [string, string | undefined][] = [
    ['Source', item.source],
    ['Campaign', item.campaign ?? undefined],
    ['UTM source', item.meta.utm_source],
    ['UTM medium', item.meta.utm_medium],
    ['UTM term', item.meta.utm_term],
    ['UTM content', item.meta.utm_content],
    ['Page URL', item.meta.pageUrl],
    ['Referrer', item.meta.referrer],
    ['Website', item.originHost],
  ];

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Response details" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <div className="muted small">{item.formName}</div>
            <h2>Response</h2>
            <div className="muted small">{new Date(item.createdAt).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'medium' })}</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="drawer-body">
          <div className="section-title">Answers</div>
          <dl className="kv">
            {fields.map((f) => (
              <div key={f.id}>
                <dt>{f.label}</dt>
                <dd>{display(item.data[f.id])}</dd>
              </div>
            ))}
            {extra.map((k) => (
              <div key={k}>
                <dt>
                  {k} <span className="badge badge-gray">removed field</span>
                </dt>
                <dd>{display(item.data[k])}</dd>
              </div>
            ))}
          </dl>
          <div className="section-title">Lead source</div>
          <dl className="kv">
            {meta
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd className="break">{v}</dd>
                </div>
              ))}
          </dl>
          {item.webhookStatus && (
            <>
              <div className="section-title">Webhook</div>
              <span className={`badge ${WEBHOOK_BADGE[item.webhookStatus]}`}>{item.webhookStatus}</span>
              {item.webhookError && <p className="small muted">{item.webhookError}</p>}
            </>
          )}
          <div className="muted small drawer-id">ID: {item.id}</div>
        </div>
        <div className="drawer-foot">
          {onDelete ? (
            <button className="btn btn-danger" onClick={onDelete}>
              Delete response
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
