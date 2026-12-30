import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { api, errorMessage } from '../api';
import { timeAgo } from '../permissions';
import type { AdminCompany, AuditCategorySummary, AuditEntry, Paged } from '../types';
import { actionLabel, auditDetail, deviceLabel } from './CompanyPage';

type Range = 'today' | '7d' | '30d' | 'all';
const RANGES: { key: Range; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: '7d', label: '7 days' },
  { key: '30d', label: '30 days' },
  { key: 'all', label: 'All time' },
];

function rangeStart(r: Range): string | undefined {
  if (r === 'all') return undefined;
  const d = new Date();
  if (r === 'today') d.setHours(0, 0, 0, 0);
  else d.setDate(d.getDate() - (r === '7d' ? 7 : 30));
  return d.toISOString();
}

/** Categories that should stand out when they have entries. */
const ALERT = new Set(['security']);

/**
 * Platform admin's activity logs: everything every user and admin did, grouped by category,
 * filterable by company, person and time. Category, company and range live in the URL so a view can be shared.
 */
export function LogsPage() {
  const [params, setParams] = useSearchParams();
  const category = params.get('category') ?? '';
  const companyId = params.get('company') ?? '';
  const range = (params.get('range') as Range) || '7d';
  const [actor, setActor] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Paged<AuditEntry> | null>(null);
  const [summary, setSummary] = useState<{ total: number; categories: AuditCategorySummary[] } | null>(null);
  const [companies, setCompanies] = useState<AdminCompany[]>([]);
  const [error, setError] = useState('');

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
    setPage(1);
  };

  useEffect(() => {
    api
      .adminCompanies({ page: 1, pageSize: 100 })
      .then((r) => setCompanies(r.items))
      .catch(() => undefined);
  }, []);

  // Recomputed once per change of range, so "Today" doesn't move on every keystroke.
  const from = useMemo(() => rangeStart(range), [range]);
  const filters = useMemo(
    () => ({ scope: 'all' as const, companyId: companyId || undefined, actor: actor.trim() || undefined, from }),
    [companyId, actor, from],
  );

  useEffect(() => {
    const t = setTimeout(() => {
      setError('');
      api.adminAuditSummary(filters).then(setSummary).catch((e) => setError(errorMessage(e)));
    }, 250);
    return () => clearTimeout(t);
  }, [filters]);

  useEffect(() => {
    const t = setTimeout(() => {
      api
        .adminAudit({ ...filters, category: category || undefined, page })
        .then(setData)
        .catch((e) => setError(errorMessage(e)));
    }, 250);
    return () => clearTimeout(t);
  }, [filters, category, page]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="page page-wide">
      <header className="page-head">
        <div>
          <h1>Activity logs</h1>
          <p className="muted">
            Everything done on the platform, by platform admins and by every company's users, with IP and device. Only platform admins can see
            this page.
          </p>
        </div>
      </header>

      {error && <div className="alert alert-error">{error}</div>}

      <div className="tabs" role="tablist" aria-label="Log categories">
        <button className={`tab${!category ? ' active' : ''}`} onClick={() => set('category', '')}>
          All
          {summary && <span className="tab-count">{summary.total.toLocaleString()}</span>}
        </button>
        {summary?.categories.map((c) => (
          <button key={c.key} className={`tab${category === c.key ? ' active' : ''}`} onClick={() => set('category', c.key)}>
            {c.label}
            <span className={`tab-count${ALERT.has(c.key) && c.count > 0 ? ' tab-count-alert' : ''}`}>{c.count.toLocaleString()}</span>
          </button>
        ))}
      </div>

      <div className="card no-pad">
        <div className="toolbar-row card-pad">
          <div className="seg">
            {RANGES.map((r) => (
              <button key={r.key} className={range === r.key ? 'on' : ''} onClick={() => set('range', r.key === '7d' ? '' : r.key)}>
                {r.label}
              </button>
            ))}
          </div>
          <select className="input input-sm" value={companyId} onChange={(e) => set('company', e.target.value)} aria-label="Company">
            <option value="">All companies and platform</option>
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <input className="input input-sm" placeholder="Filter by person (email)" value={actor} onChange={(e) => (setActor(e.target.value), setPage(1))} />
          <span className="grow" />
          {data && <span className="muted small">{data.total.toLocaleString()} entries</span>}
        </div>

        {!data && !error && <div className="muted card-pad">Loading…</div>}
        {data && data.items.length === 0 && <div className="muted card-pad">Nothing recorded for these filters.</div>}
        {data && data.items.length > 0 && (
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>Company</th>
                <th>Who</th>
                <th>What</th>
                <th>Details</th>
                <th>IP / device</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((e) => (
                <tr key={e.id} className={e.action === 'access.denied' || e.action.startsWith('auth.login_') || e.action === 'auth.locked' ? 'row-alert' : undefined}>
                  <td className="small nowrap" title={new Date(e.createdAt).toLocaleString()}>
                    {timeAgo(e.createdAt)}
                  </td>
                  <td className="small">{e.company ?? (e.orgId ? <span className="muted">deleted</span> : <span className="muted">platform</span>)}</td>
                  <td className="small">{e.actorEmail}</td>
                  <td className="small strong">{actionLabel(e.action.replace(/^admin\./, 'admin: '))}</td>
                  <td className="small muted">{auditDetail(e)}</td>
                  <td className="small muted nowrap" title={e.userAgent ?? undefined}>
                    <span className="mono">{e.ip}</span>
                    {e.userAgent && <div>{deviceLabel(e.userAgent)}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {pages > 1 && (
        <div className="pager">
          <button className="btn btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            ‹ Newer
          </button>
          <span className="muted small">
            Page {page} of {pages}
          </span>
          <button className="btn btn-secondary btn-sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Older ›
          </button>
        </div>
      )}
    </div>
  );
}
