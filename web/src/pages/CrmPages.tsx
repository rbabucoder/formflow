import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { api, errorMessage } from '../api';
import { useAuth } from '../auth';
import { defaultRange, DueLabel, fmtDate, fmtDateTime, leadTitle, Person, RangePicker, roleOfUser, shiftDay, StatusBadge, useCrmLookups, activityIcon, type RangeState } from '../components/crmUi';
import { timeAgo } from '../permissions';
import type { Customer, CustomerDetail, FollowUpItem, FormPerformance, ReportData, ReportType } from '../types';
import { LeadDrawer } from './LeadsPage';

// ---------------- Follow-ups ----------------

const WHEN: { key: string; label: string }[] = [
  { key: 'overdue', label: 'Overdue' },
  { key: 'today', label: 'Today' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'done', label: 'Done' },
];

export function FollowUpsPage() {
  const { can } = useAuth();
  const { people } = useCrmLookups();
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const [when, setWhen] = useState('overdue');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ items: FollowUpItem[]; total: number; pageSize: number } | null>(null);
  const [summary, setSummary] = useState<{ overdue: number; today: number } | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [lead, setLead] = useState<string | null>(null);

  useEffect(() => {
    api.listFollowUps({ scope, when, page }).then(setData).catch((e) => setError(errorMessage(e)));
    api.followUpSummary().then(setSummary).catch(() => undefined);
  }, [scope, when, page, reload]);

  async function toggle(id: string, done: boolean) {
    try {
      await api.updateFollowUp(id, { done });
      setReload((n) => n + 1);
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="page page-wide">
      <header className="page-head">
        <div>
          <h1>Follow-ups</h1>
          <p className="muted">
            Reminders for calls and replies.{' '}
            {summary && (
              <>
                You have <strong className={summary.overdue ? 'text-danger' : ''}>{summary.overdue} overdue</strong> and <strong>{summary.today} due today</strong>.
              </>
            )}{' '}
            Assignees also get an email when a follow-up falls due.
          </p>
        </div>
        <div className="seg">
          <button className={scope === 'mine' ? 'on' : ''} onClick={() => (setScope('mine'), setPage(1))}>
            Mine
          </button>
          <button className={scope === 'all' ? 'on' : ''} onClick={() => (setScope('all'), setPage(1))}>
            Everyone
          </button>
        </div>
      </header>
      <div className="tabs">
        {WHEN.map((w) => (
          <button key={w.key} className={`tab${when === w.key ? ' active' : ''}`} onClick={() => (setWhen(w.key), setPage(1))}>
            {w.label}
          </button>
        ))}
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="card no-pad">
        {!data && <div className="muted card-pad">Loading…</div>}
        {data && data.items.length === 0 && <div className="muted card-pad">Nothing here. 🎉</div>}
        {data && data.items.length > 0 && (
          <table className="table table-hover">
            <thead>
              <tr>
                <th className="check-col" />
                <th>Due</th>
                <th>Lead</th>
                <th>Note</th>
                <th>Owner</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((f) => (
                <tr key={f.id} onClick={() => setLead(f.lead.id)}>
                  <td className="check-col" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={!!f.doneAt} disabled={!can('leads.manage')} onChange={(e) => toggle(f.id, e.target.checked)} aria-label="Done" />
                  </td>
                  <td className="small nowrap">
                    <DueLabel iso={f.dueAt} done={!!f.doneAt} />
                  </td>
                  <td>
                    <div className="strong">{leadTitle(f.lead)}</div>
                    <div className="muted small">
                      {f.lead.formName}
                      {f.lead.phone ? ` · ${f.lead.phone}` : ''}
                    </div>
                  </td>
                  <td className="small">{f.note || <span className="muted">—</span>}</td>
                  <td className="small">
                    <Person p={f.assignee} people={people} empty="—" />
                  </td>
                  <td>
                    <StatusBadge status={f.lead.status} />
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
            ‹ Prev
          </button>
          <span className="muted small">
            Page {page} of {pages}
          </span>
          <button className="btn btn-secondary btn-sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Next ›
          </button>
        </div>
      )}
      {lead && <LeadDrawer id={lead} people={people} onClose={() => setLead(null)} onChanged={() => setReload((n) => n + 1)} onOpen={setLead} />}
    </div>
  );
}

// ---------------- Customers ----------------

export function CustomersPage() {
  const [params, setParams] = useSearchParams();
  const { people } = useCrmLookups();
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  const [sort, setSort] = useState('updatedAt');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ items: Customer[]; total: number; pageSize: number } | null>(null);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState<CustomerDetail | null>(null);
  const [lead, setLead] = useState<string | null>(null);
  const open = params.get('customer');

  useEffect(() => {
    const t = setTimeout(() => (setDq(q.trim()), setPage(1)), 300);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    api
      .listCustomers({ q: dq, sort, dir: sort === 'name' ? 'asc' : 'desc', page })
      .then(setData)
      .catch((e) => setError(errorMessage(e)));
  }, [dq, sort, page]);
  useEffect(() => {
    setDetail(null);
    if (open) api.getCustomer(open).then(setDetail).catch((e) => setError(errorMessage(e)));
  }, [open]);

  const close = () => {
    const next = new URLSearchParams(params);
    next.delete('customer');
    setParams(next);
  };
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="page page-wide">
      <header className="page-head">
        <div>
          <h1>Customers</h1>
          <p className="muted">One record per person across all forms, matched by email or phone, with their full enquiry history.</p>
        </div>
      </header>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="card no-pad">
        <div className="toolbar-row card-pad">
          <input className="input input-sm search" placeholder="Search name, email or phone" value={q} onChange={(e) => setQ(e.target.value)} />
          <span className="grow" />
          <select className="input input-sm" value={sort} onChange={(e) => (setSort(e.target.value), setPage(1))} aria-label="Sort">
            <option value="updatedAt">Recently active</option>
            <option value="createdAt">Newest customers</option>
            <option value="name">Name (A–Z)</option>
          </select>
          {data && <span className="muted small">{data.total.toLocaleString()} customers</span>}
        </div>
        {data && data.items.length === 0 && <div className="muted card-pad">No customers yet. They appear as forms are submitted with an email or phone.</div>}
        {data && data.items.length > 0 && (
          <table className="table table-hover">
            <thead>
              <tr>
                <th>Customer</th>
                <th className="num">Enquiries</th>
                <th className="num">Converted</th>
                <th>Latest</th>
                <th>Last enquiry</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((c) => (
                <tr key={c.id} onClick={() => setParams({ customer: c.id })}>
                  <td>
                    <div className="strong">{c.name || c.email || c.phone}</div>
                    <div className="muted small">{[c.email, c.phone].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td className="num">{c.leads}</td>
                  <td className="num">{c.converted}</td>
                  <td className="small">
                    {c.lastStatus && <StatusBadge status={c.lastStatus} />} <span className="muted">{c.lastForm}</span>
                  </td>
                  <td className="small">{timeAgo(c.lastLeadAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {pages > 1 && (
        <div className="pager">
          <button className="btn btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            ‹ Prev
          </button>
          <span className="muted small">
            Page {page} of {pages}
          </span>
          <button className="btn btn-secondary btn-sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Next ›
          </button>
        </div>
      )}

      {open && !lead && (
        <div className="drawer-backdrop" onClick={close}>
          <aside className="drawer drawer-wide" role="dialog" aria-modal="true" aria-label="Customer" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-head">
              <div>
                <div className="muted small">Customer</div>
                <h2>{detail ? detail.name || detail.email || detail.phone : 'Loading…'}</h2>
                {detail && <div className="muted small">{[detail.email, detail.phone].filter(Boolean).join(' · ')} · since {fmtDate(detail.createdAt)}</div>}
              </div>
              <button className="icon-btn" onClick={close} aria-label="Close">
                ✕
              </button>
            </div>
            <div className="drawer-body">
              {detail && (
                <>
                  <h3 className="section-title">Enquiries ({detail.leads.length})</h3>
                  <table className="table table-hover">
                    <tbody>
                      {detail.leads.map((l) => (
                        <tr key={l.id} onClick={() => setLead(l.id)}>
                          <td>
                            <div className="strong">{l.formName}</div>
                            <div className="muted small">{fmtDateTime(l.createdAt)} · {l.source}</div>
                          </td>
                          <td>
                            <StatusBadge status={l.status} />
                          </td>
                          <td className="small">
                            <Person p={l.assignee} people={people} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <h3 className="section-title">Interaction history</h3>
                  <ul className="activity-list">
                    {detail.activities.map((a) => (
                      <li key={a.id}>
                        <span className="act-icon" aria-hidden>
                          {activityIcon(a.type)}
                        </span>
                        <div className="grow">
                          <div className="small">
                            <strong>{a.userName || 'System'}</strong>
                            {roleOfUser(people, a.userId) && <span className="role-tag role-tag-inline">{roleOfUser(people, a.userId)}</span>} <span className="muted">· {timeAgo(a.createdAt)}</span>
                          </div>
                          <div className="act-body">{a.body}</div>
                        </div>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </aside>
        </div>
      )}
      {lead && <LeadDrawer id={lead} people={people} onClose={() => setLead(null)} onChanged={() => open && api.getCustomer(open).then(setDetail)} onOpen={setLead} />}
    </div>
  );
}

// ---------------- Form analytics ----------------

type FormSort = 'submissions' | 'views' | 'conversionRate' | 'completionRate' | 'leadConversionRate' | 'change' | 'name';
const FORM_COLS: { key: FormSort; label: string; num?: boolean; hint?: string }[] = [
  { key: 'name', label: 'Form' },
  { key: 'views', label: 'Views', num: true },
  { key: 'submissions', label: 'Submissions', num: true },
  { key: 'completionRate', label: 'Completed', num: true, hint: 'Of visitors who started filling, how many submitted' },
  { key: 'conversionRate', label: 'View → submit', num: true },
  { key: 'leadConversionRate', label: 'Lead conv.', num: true, hint: 'Leads now marked Converted' },
  { key: 'change', label: 'vs compare', num: true },
];

export function FormAnalyticsPage() {
  const [range, setRange] = useState<RangeState>(defaultRange('30d'));
  const [compareOn, setCompareOn] = useState(false);
  const [compare, setCompare] = useState<RangeState>({ preset: 'custom', from: shiftDay(range.from, -30), to: shiftDay(range.from, -1) });
  const [data, setData] = useState<{ range: { from: string; to: string }; compare: { from: string; to: string }; forms: FormPerformance[] } | null>(null);
  const [sort, setSort] = useState<FormSort>('submissions');
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .analyticsForms({ from: range.from, to: range.to, ...(compareOn ? { compareFrom: compare.from, compareTo: compare.to } : {}) })
      .then((d) => (setData(d), setError('')))
      .catch((e) => setError(errorMessage(e)));
  }, [range.from, range.to, compareOn, compare.from, compare.to]);

  const rows = useMemo(() => {
    if (!data) return [];
    const list = [...data.forms];
    list.sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name) : ((b[sort] as number | null) ?? -Infinity) - ((a[sort] as number | null) ?? -Infinity)));
    return list;
  }, [data, sort]);
  // "Top performer": the form with the best view→submit rate among forms with meaningful traffic.
  const best = useMemo(() => {
    const eligible = (data?.forms ?? []).filter((f) => f.views >= 10 && f.submissions > 0);
    return eligible.sort((a, b) => b.conversionRate - a.conversionRate)[0]?.id ?? (data?.forms.find((f) => f.submissions > 0)?.id ?? null);
  }, [data]);
  const totals = data?.forms.reduce((a, f) => ({ views: a.views + f.views, submissions: a.submissions + f.submissions, incomplete: a.incomplete + f.incomplete }), { views: 0, submissions: 0, incomplete: 0 });

  return (
    <div className="page page-wide">
      <header className="page-head">
        <div>
          <h1>Form analytics</h1>
          <p className="muted">How each form performs: views, submissions, incomplete fills and conversion, compared with another period.</p>
        </div>
      </header>
      <div className="filter-bar">
        <RangePicker value={range} onChange={setRange} />
        <label className="checkbox-row small">
          <input type="checkbox" checked={compareOn} onChange={(e) => setCompareOn(e.target.checked)} /> Compare with custom range
        </label>
        {compareOn && <RangePicker value={compare} onChange={(v) => setCompare({ ...v, preset: v.preset })} />}
        {data && <span className="muted small">Comparing with {data.compare.from} to {data.compare.to}</span>}
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      {totals && (
        <div className="stats">
          <div className="stat">
            <span className="stat-label">Views</span>
            <div className="stat-value">{totals.views.toLocaleString()}</div>
          </div>
          <div className="stat">
            <span className="stat-label">Successful submissions</span>
            <div className="stat-value">{totals.submissions.toLocaleString()}</div>
          </div>
          <div className="stat">
            <span className="stat-label">Incomplete</span>
            <div className="stat-value">{totals.incomplete.toLocaleString()}</div>
          </div>
          <div className="stat">
            <span className="stat-label">Forms</span>
            <div className="stat-value">{data!.forms.length}</div>
          </div>
        </div>
      )}
      <div className="card no-pad">
        {data && data.forms.length === 0 && <div className="muted card-pad">No forms yet.</div>}
        {rows.length > 0 && (
          <div className="scroll-x">
            <table className="table">
              <thead>
                <tr>
                  {FORM_COLS.map((c) => (
                    <th key={c.key} className={`sortable${c.num ? ' num' : ''}`} title={c.hint} aria-sort={sort === c.key ? 'descending' : 'none'}>
                      <button onClick={() => setSort(c.key)}>
                        {c.label}
                        {sort === c.key && <span className="sort-ind">▼</span>}
                      </button>
                    </th>
                  ))}
                  <th className="num">Incomplete</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((f) => (
                  <tr key={f.id}>
                    <td>
                      <span className="strong">{f.name}</span> {f.id === best && <span className="badge badge-green">Top performer</span>}
                      {!f.isActive && <span className="badge badge-gray">Paused</span>}
                    </td>
                    <td className="num">{f.views.toLocaleString()}</td>
                    <td className="num">
                      <strong>{f.submissions.toLocaleString()}</strong>
                    </td>
                    <td className="num">{f.starts ? `${f.completionRate}%` : '—'}</td>
                    <td className="num">{f.views ? `${f.conversionRate}%` : '—'}</td>
                    <td className="num">{f.submissions ? `${f.leadConversionRate}%` : '—'}</td>
                    <td className={`num${f.change == null ? ' muted' : f.change > 0 ? ' text-good' : f.change < 0 ? ' text-danger' : ''}`} title={`${f.previous.submissions} submissions in comparison period`}>
                      {f.change == null ? (f.submissions ? 'new' : '—') : `${f.change > 0 ? '▲' : f.change < 0 ? '▼' : ''} ${Math.abs(f.change)}%`}
                    </td>
                    <td className="num">{f.incomplete.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <p className="muted small">Views and incomplete fills are counted by the embedded widget from today onward; older periods show submissions only.</p>
    </div>
  );
}

// ---------------- Reports ----------------

const REPORTS: { type: ReportType; title: string; desc: string; needsExport?: boolean }[] = [
  { type: 'forms', title: 'Form-wise submissions', desc: 'Views, submissions, incomplete and conversion per form, with change vs the previous period.' },
  { type: 'leads', title: 'Lead generation', desc: 'Every lead in the period with contact, status, owner, source and follow-up.', needsExport: true },
  { type: 'conversions', title: 'Lead conversion', desc: 'Leads by status and conversion rate by source.' },
  { type: 'daily', title: 'Date-wise performance', desc: 'Views, starts, submissions and conversions per day, week, month or year.' },
  { type: 'team', title: 'Team performance', desc: 'Assigned leads, statuses, conversion and follow-ups per team member.' },
];

export function ReportsPage() {
  const { can } = useAuth();
  const { forms } = useCrmLookups();
  const [type, setType] = useState<ReportType>('forms');
  const [range, setRange] = useState<RangeState>(defaultRange('30d'));
  const [formId, setFormId] = useState('');
  const [interval, setInterval] = useState('');
  const [data, setData] = useState<ReportData | null>(null);
  const [error, setError] = useState('');
  const params = { from: range.from, to: range.to, formId: formId || undefined, interval: (interval || undefined) as never };

  useEffect(() => {
    setData(null);
    setError('');
    api
      .report(type, params)
      .then(setData)
      .catch((e) => setError(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, range.from, range.to, formId, interval]);

  const available = REPORTS.filter((r) => !r.needsExport || can('responses.export'));

  return (
    <div className="page page-wide">
      <header className="page-head">
        <div>
          <h1>Reports</h1>
          <p className="muted">Pick a report and a period, preview it, and download it as a CSV file (opens in Excel).</p>
        </div>
      </header>
      <div className="report-grid">
        {available.map((r) => (
          <button key={r.type} className={`report-card${type === r.type ? ' on' : ''}`} onClick={() => setType(r.type)}>
            <strong>{r.title}</strong>
            <span className="muted small">{r.desc}</span>
          </button>
        ))}
      </div>
      <div className="filter-bar">
        <RangePicker value={range} onChange={setRange} />
        <select className="input input-sm" value={formId} onChange={(e) => setFormId(e.target.value)} aria-label="Form">
          <option value="">All forms</option>
          {forms.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
        {type === 'daily' && (
          <select className="input input-sm" value={interval} onChange={(e) => setInterval(e.target.value)} aria-label="Group by">
            <option value="">Auto</option>
            <option value="day">Daily</option>
            <option value="week">Weekly</option>
            <option value="month">Monthly</option>
            <option value="year">Yearly</option>
          </select>
        )}
        <span className="grow" />
        <a className="btn btn-primary btn-sm" href={api.reportCsvUrl(type, params)} download>
          ⬇ Download CSV
        </a>
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="card no-pad">
        <div className="card-head card-pad-h">
          <h3>{data?.title ?? 'Loading…'}</h3>
          {data && (
            <span className="muted small">
              {data.from} to {data.to} · {data.rows.length.toLocaleString()} rows
            </span>
          )}
        </div>
        {data && data.rows.length === 0 && <div className="muted card-pad">No data for this period.</div>}
        {data && data.rows.length > 0 && (
          <div className="scroll-x">
            <table className="table">
              <thead>
                <tr>
                  {data.header.map((h, j) => (
                    <th key={h} className={typeof data.rows[0]?.[j] === 'number' ? 'num' : undefined}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.slice(0, 200).map((r, i) => (
                  <tr key={i}>
                    {r.map((c, j) => (
                      <td key={j} className={typeof c === 'number' ? 'num' : 'small'}>
                        {typeof c === 'number' ? c.toLocaleString() : /^\d{4}-\d{2}-\d{2}T/.test(c) ? fmtDateTime(c) : c}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {data.rows.length > 200 && <div className="muted small card-pad">Showing the first 200 rows. Download the CSV for all {data.rows.length.toLocaleString()}.</div>}
          </div>
        )}
      </div>
    </div>
  );
}
