import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, errorMessage } from '../api';
import { useAuth } from '../auth';
import {
  ACTIVITY_TYPES,
  activityIcon,
  dayOf,
  DueLabel,
  fmtDate,
  fmtDateTime,
  LEAD_STATUSES,
  leadTitle,
  localToIso,
  shiftDay,
  StatusBadge,
  statusLabel,
  useCrmLookups,
  Person,
  personOption,
  roleOfUser,
} from '../components/crmUi';
import { timeAgo } from '../permissions';
import type { LeadDetail, LeadList, LeadQuery, LeadStatus, PersonRef } from '../types';

const SORTS: { key: NonNullable<LeadQuery['sort']>; label: string }[] = [
  { key: 'createdAt', label: 'Date received' },
  { key: 'nextFollowUpAt', label: 'Next follow-up' },
  { key: 'statusChangedAt', label: 'Last status change' },
  { key: 'leadName', label: 'Name' },
];

/** Start/end of a local day as ISO, for the API's date filter. */
const dayStartIso = (d: string) => new Date(`${d}T00:00:00`).toISOString();
const dayEndIso = (d: string) => new Date(`${d}T23:59:59.999`).toISOString();

/** CRM: every submission is a lead. Filter, assign, move through statuses, and work each lead in its drawer. */
export function LeadsPage() {
  const { me, can } = useAuth();
  const [params, setParams] = useSearchParams();
  const { forms, people } = useCrmLookups();
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [sort, setSort] = useState<NonNullable<LeadQuery['sort']>>('createdAt');
  const [dir, setDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [data, setData] = useState<LeadList | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [reload, setReload] = useState(0);

  const status = (params.get('status') ?? '') as LeadStatus | '';
  const assignee = params.get('assignee') ?? '';
  const formId = params.get('form') ?? '';
  const followUp = (params.get('followUp') ?? '') as LeadQuery['followUp'];
  const openLead = params.get('lead');

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: key !== 'lead' });
    if (key !== 'lead') {
      setPage(1);
      setSelected(new Set());
    }
  };

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQ(q.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const query = useMemo<LeadQuery>(
    () => ({
      status,
      assignee,
      formId,
      followUp,
      q: debouncedQ,
      from: from ? dayStartIso(from) : undefined,
      to: to ? dayEndIso(to) : undefined,
      sort,
      dir,
      page,
      pageSize,
    }),
    [status, assignee, formId, followUp, debouncedQ, from, to, sort, dir, page, pageSize],
  );

  useEffect(() => {
    let live = true;
    api
      .listLeads(query)
      .then((d) => live && (setData(d), setError('')))
      .catch((e) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [query, reload]);

  const refresh = useCallback(() => setReload((n) => n + 1), []);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const allCount = data ? Object.values(data.counts).reduce((a, b) => a + b, 0) : 0;
  const canManage = can('leads.manage');
  const canAssign = can('leads.assign');

  async function bulk(change: { status?: LeadStatus; assigneeId?: string | null }) {
    try {
      await api.bulkUpdateLeads({ ids: [...selected], ...change });
      setSelected(new Set());
      refresh();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const filtersOn = !!(assignee || formId || followUp || debouncedQ || from || to);

  return (
    <div className="page page-wide">
      <header className="page-head">
        <div>
          <h1>Leads</h1>
          <p className="muted">Every form submission becomes a lead. Assign it, follow up, and track it to conversion.</p>
        </div>
        <div className="head-actions">
          <Link className="btn btn-secondary btn-sm" to="/follow-ups">
            Follow-ups
          </Link>
          <Link className="btn btn-secondary btn-sm" to="/customers">
            Customers
          </Link>
        </div>
      </header>

      <div className="tabs" role="tablist" aria-label="Lead status">
        <button className={`tab${!status ? ' active' : ''}`} onClick={() => setParam('status', '')}>
          All<span className="tab-count">{allCount.toLocaleString()}</span>
        </button>
        {LEAD_STATUSES.map((s) => (
          <button key={s.key} className={`tab${status === s.key ? ' active' : ''}`} onClick={() => setParam('status', s.key)}>
            {s.label}
            <span className="tab-count">{(data?.counts[s.key] ?? 0).toLocaleString()}</span>
          </button>
        ))}
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {selected.size > 0 && canManage && (
        <div className="bulk-bar">
          <strong>{selected.size} selected</strong>
          <select className="input input-sm" value="" onChange={(e) => e.target.value && bulk({ status: e.target.value as LeadStatus })} aria-label="Set status">
            <option value="">Set status…</option>
            {LEAD_STATUSES.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
          <select
            className="input input-sm"
            value=""
            onChange={(e) => e.target.value && bulk({ assigneeId: e.target.value === '-' ? null : e.target.value })}
            aria-label="Assign to"
          >
            <option value="">Assign to…</option>
            {(canAssign ? people : people.filter((p) => p.id === me?.user.id)).map((p) => (
              <option key={p.id} value={p.id}>
                {personOption(p, me?.user.id)}
              </option>
            ))}
            {canAssign && <option value="-">Unassign</option>}
          </select>
          <span className="grow" />
          <button className="btn btn-ghost btn-sm" onClick={() => setSelected(new Set())}>
            Clear
          </button>
        </div>
      )}

      <div className="card no-pad">
        <div className="toolbar-row card-pad">
          <input className="input input-sm search" placeholder="Search name, email, phone or any answer" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="input input-sm" value={formId} onChange={(e) => setParam('form', e.target.value)} aria-label="Form">
            <option value="">All forms</option>
            {forms.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
          <select className="input input-sm" value={assignee} onChange={(e) => setParam('assignee', e.target.value)} aria-label="Assigned to">
            <option value="">Anyone</option>
            <option value="me">Assigned to me</option>
            <option value="none">Unassigned</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {personOption(p)}
              </option>
            ))}
          </select>
          <select className="input input-sm" value={followUp ?? ''} onChange={(e) => setParam('followUp', e.target.value)} aria-label="Follow-up">
            <option value="">Any follow-up</option>
            <option value="overdue">Follow-up overdue</option>
            <option value="today">Follow-up today</option>
            <option value="upcoming">Follow-up upcoming</option>
            <option value="none">No follow-up</option>
          </select>
          <span className="date-pair">
            <input className="input input-sm" type="date" value={from} max={to || undefined} onChange={(e) => (setFrom(e.target.value), setPage(1))} aria-label="Received from" />
            <span className="muted">to</span>
            <input className="input input-sm" type="date" value={to} min={from || undefined} onChange={(e) => (setTo(e.target.value), setPage(1))} aria-label="Received to" />
          </span>
          <div className="seg seg-inline">
            <button className={from === shiftDay(dayOf(new Date()), -6) && !to ? 'on' : ''} onClick={() => (setFrom(shiftDay(dayOf(new Date()), -6)), setTo(''), setPage(1))}>
              7d
            </button>
            <button className={from === shiftDay(dayOf(new Date()), -29) && !to ? 'on' : ''} onClick={() => (setFrom(shiftDay(dayOf(new Date()), -29)), setTo(''), setPage(1))}>
              30d
            </button>
          </div>
          <span className="grow" />
          <select className="input input-sm" value={sort} onChange={(e) => (setSort(e.target.value as typeof sort), setPage(1))} aria-label="Sort by">
            {SORTS.map((s) => (
              <option key={s.key} value={s.key}>
                Sort: {s.label}
              </option>
            ))}
          </select>
          <button className="btn btn-secondary btn-sm" onClick={() => (setDir(dir === 'desc' ? 'asc' : 'desc'), setPage(1))} title="Change order">
            {sort === 'createdAt' ? (dir === 'desc' ? 'Newest first' : 'Oldest first') : dir === 'desc' ? '↓ Desc' : '↑ Asc'}
          </button>
          {filtersOn && (
            <button
              className="link-btn small"
              onClick={() => {
                setQ('');
                setFrom('');
                setTo('');
                const next = new URLSearchParams();
                if (status) next.set('status', status);
                setParams(next, { replace: true });
              }}
            >
              Clear filters
            </button>
          )}
        </div>

        {!data && !error && <div className="muted card-pad">Loading…</div>}
        {data && data.items.length === 0 && <div className="muted card-pad">No leads match these filters.</div>}
        {data && data.items.length > 0 && (
          <div className="scroll-x">
            <table className="table table-hover">
              <thead>
                <tr>
                  {canManage && (
                    <th className="check-col">
                      <input
                        type="checkbox"
                        aria-label="Select all on this page"
                        checked={data.items.every((l) => selected.has(l.id))}
                        onChange={(e) => setSelected(e.target.checked ? new Set(data.items.map((l) => l.id)) : new Set())}
                      />
                    </th>
                  )}
                  <th>Lead</th>
                  <th>Status</th>
                  <th>Assigned to</th>
                  <th>Form · source</th>
                  <th>Next follow-up</th>
                  <th>Received</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((l) => (
                  <tr key={l.id} className={selected.has(l.id) ? 'selected' : undefined} onClick={() => setParam('lead', l.id)}>
                    {canManage && (
                      <td className="check-col" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Select ${leadTitle(l)}`}
                          checked={selected.has(l.id)}
                          onChange={(e) => {
                            const next = new Set(selected);
                            if (e.target.checked) next.add(l.id);
                            else next.delete(l.id);
                            setSelected(next);
                          }}
                        />
                      </td>
                    )}
                    <td>
                      <div className="strong">{leadTitle(l)}</div>
                      <div className="muted small">{[l.email, l.phone].filter(Boolean).join(' · ') || '—'}</div>
                    </td>
                    <td>
                      <StatusBadge status={l.status} />
                    </td>
                    <td className="small">
                      <Person p={l.assignee} people={people} />
                    </td>
                    <td className="small">
                      <div>{l.formName}</div>
                      <div className="muted">{l.source}</div>
                    </td>
                    <td className="small">
                      <DueLabel iso={l.nextFollowUpAt} />
                    </td>
                    <td className="small nowrap" title={fmtDateTime(l.createdAt)}>
                      {timeAgo(l.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {data && data.total > 0 && (
        <div className="pager">
          <select className="input input-sm" value={pageSize} onChange={(e) => (setPageSize(Number(e.target.value)), setPage(1))} aria-label="Rows per page">
            {[10, 25, 50, 100].map((n) => (
              <option key={n} value={n}>
                {n} / page
              </option>
            ))}
          </select>
          <button className="btn btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            ‹ Prev
          </button>
          <span className="muted small">
            Page {page} of {pages} · {data.total.toLocaleString()} leads
          </span>
          <button className="btn btn-secondary btn-sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Next ›
          </button>
        </div>
      )}

      {openLead && <LeadDrawer id={openLead} people={people} onClose={() => setParam('lead', '')} onChanged={refresh} onOpen={(id) => setParam('lead', id)} />}
    </div>
  );
}

/** One lead: status, owner, answers, timeline, notes and follow-ups. */
export function LeadDrawer({ id, people, onClose, onChanged, onOpen }: { id: string; people: PersonRef[]; onClose: () => void; onChanged: () => void; onOpen: (id: string) => void }) {
  const { me, can } = useAuth();
  const [lead, setLead] = useState<LeadDetail | null>(null);
  const [error, setError] = useState('');
  const [noteType, setNoteType] = useState('note');
  const [note, setNote] = useState('');
  const [fuDate, setFuDate] = useState(shiftDay(dayOf(new Date()), 1));
  const [fuTime, setFuTime] = useState('10:00');
  const [fuNote, setFuNote] = useState('');
  const [busy, setBusy] = useState(false);
  const canManage = can('leads.manage');
  const canAssign = can('leads.assign');

  const load = useCallback(() => {
    api
      .getLead(id)
      .then((l) => (setLead(l), setError('')))
      .catch((e) => setError(errorMessage(e)));
  }, [id]);
  useEffect(() => {
    setLead(null);
    load();
  }, [load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await fn();
      load();
      onChanged();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const assignable = canAssign ? people : people.filter((p) => p.id === me?.user.id);

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="drawer drawer-wide" role="dialog" aria-modal="true" aria-label="Lead details" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <div className="muted small">{lead ? `${lead.formName} · ${fmtDateTime(lead.createdAt)}` : 'Lead'}</div>
            <h2>{lead ? leadTitle(lead) : 'Loading…'}</h2>
            {lead && <div className="muted small">{[lead.email, lead.phone].filter(Boolean).join(' · ')}</div>}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="drawer-body">
          {error && <div className="alert alert-error">{error}</div>}
          {lead && (
            <>
              <div className="lead-controls">
                <label>
                  <span className="lbl">Status</span>
                  <select className="input input-sm" value={lead.status} disabled={!canManage || busy} onChange={(e) => act(() => api.updateLead(lead.id, { status: e.target.value as LeadStatus }))}>
                    {LEAD_STATUSES.map((s) => (
                      <option key={s.key} value={s.key}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span className="lbl">Assigned to</span>
                  <select
                    className="input input-sm"
                    value={lead.assignee?.id ?? ''}
                    disabled={!canManage || busy || (!canAssign && !!lead.assignee && lead.assignee.id !== me?.user.id)}
                    onChange={(e) => act(() => api.updateLead(lead.id, { assigneeId: e.target.value || null }))}
                  >
                    <option value="">Unassigned</option>
                    {lead.assignee && !assignable.some((p) => p.id === lead.assignee!.id) && <option value={lead.assignee.id}>{personOption({ ...lead.assignee, role: people.find((x) => x.id === lead.assignee!.id)?.role })}</option>}
                    {assignable.map((p) => (
                      <option key={p.id} value={p.id}>
                        {personOption(p, me?.user.id)}
                      </option>
                    ))}
                  </select>
                </label>
                <div>
                  <span className="lbl">Source</span>
                  <div className="small">{lead.source}{lead.campaign ? ` · ${lead.campaign}` : ''}</div>
                </div>
              </div>

              <h3 className="section-title">Follow-ups</h3>
              {lead.followUps.length === 0 && <p className="muted small">No follow-ups scheduled.</p>}
              <ul className="fu-list">
                {lead.followUps.map((f) => (
                  <li key={f.id} className={f.doneAt ? 'done' : ''}>
                    <input
                      type="checkbox"
                      checked={!!f.doneAt}
                      disabled={!canManage || busy}
                      onChange={(e) => act(() => api.updateFollowUp(f.id, { done: e.target.checked }))}
                      aria-label="Mark done"
                    />
                    <div className="grow">
                      <DueLabel iso={f.dueAt} done={!!f.doneAt} />
                      {f.note && <div className="small">{f.note}</div>}
                      <div className="muted small">
                        {f.assignee ? (
                          <>
                            For <Person p={f.assignee} people={people} inline />
                          </>
                        ) : (
                          'No owner'
                        )}
                        {f.doneAt ? ` · done ${timeAgo(f.doneAt)}${f.doneBy ? ` by ${f.doneBy.name || f.doneBy.email}` : ''}` : ''}
                      </div>
                    </div>
                    {canManage && (
                      <button className="icon-btn" title="Delete follow-up" aria-label="Delete follow-up" onClick={() => act(() => api.deleteFollowUp(f.id))}>
                        🗑
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {canManage && (
                <form
                  className="inline-form fu-form"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (await act(() => api.addFollowUp(lead.id, { dueAt: localToIso(fuDate, fuTime), note: fuNote.trim() }))) setFuNote('');
                  }}
                >
                  <input className="input input-sm" type="date" value={fuDate} onChange={(e) => setFuDate(e.target.value)} required aria-label="Follow-up date" />
                  <input className="input input-sm" type="time" value={fuTime} onChange={(e) => setFuTime(e.target.value)} aria-label="Follow-up time" />
                  <input className="input input-sm grow" placeholder="What to do (optional)" value={fuNote} maxLength={1000} onChange={(e) => setFuNote(e.target.value)} />
                  <button className="btn btn-secondary btn-sm" disabled={busy}>
                    Add reminder
                  </button>
                </form>
              )}

              <h3 className="section-title">Activity</h3>
              {canManage && (
                <form
                  className="note-form"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (note.trim() && (await act(() => api.addLeadActivity(lead.id, { type: noteType, body: note.trim() })))) setNote('');
                  }}
                >
                  <div className="seg seg-inline">
                    {ACTIVITY_TYPES.map((t) => (
                      <button type="button" key={t.key} className={noteType === t.key ? 'on' : ''} onClick={() => setNoteType(t.key)}>
                        {t.icon} {t.label}
                      </button>
                    ))}
                  </div>
                  <textarea className="input" rows={2} placeholder={noteType === 'note' ? 'Add a note or comment…' : `What happened on the ${noteType}?`} value={note} maxLength={5000} onChange={(e) => setNote(e.target.value)} />
                  <button className="btn btn-primary btn-sm" disabled={busy || !note.trim()}>
                    Save
                  </button>
                </form>
              )}
              <ul className="activity-list">
                {lead.activities.map((a) => (
                  <li key={a.id} className={`act-${a.type}`}>
                    <span className="act-icon" aria-hidden>
                      {activityIcon(a.type)}
                    </span>
                    <div className="grow">
                      <div className="small">
                        <strong>{a.userName || 'System'}</strong>
                        {roleOfUser(people, a.userId) && <span className="role-tag role-tag-inline">{roleOfUser(people, a.userId)}</span>} <span className="muted">· {ACTIVITY_TYPES.find((t) => t.key === a.type)?.label ?? ''} {timeAgo(a.createdAt)}</span>
                      </div>
                      <div className="act-body">{a.body}</div>
                    </div>
                  </li>
                ))}
              </ul>

              <h3 className="section-title">Answers</h3>
              <dl className="kv">
                {lead.fields.map((f) => {
                  const v = lead.data[f.id];
                  return (
                    <div key={f.id}>
                      <dt>{f.label}</dt>
                      <dd>{v == null || v === '' ? <span className="muted">—</span> : Array.isArray(v) ? v.join(', ') : String(v)}</dd>
                    </div>
                  );
                })}
                <div>
                  <dt>Website</dt>
                  <dd>{lead.originHost}</dd>
                </div>
                {lead.meta.pageUrl && (
                  <div>
                    <dt>Page</dt>
                    <dd className="break">{lead.meta.pageUrl}</dd>
                  </div>
                )}
              </dl>

              {lead.contact && (
                <>
                  <h3 className="section-title">Customer history</h3>
                  <p className="small">
                    <Link to={`/customers?customer=${lead.contact.id}`}>{lead.contact.name || lead.contact.email || lead.contact.phone}</Link>
                    <span className="muted"> · {lead.contact.otherLeads.length + 1} enquiries in total</span>
                  </p>
                  {lead.contact.otherLeads.length > 0 && (
                    <ul className="plain-list">
                      {lead.contact.otherLeads.map((o) => (
                        <li key={o.id}>
                          <button className="link-btn" onClick={() => onOpen(o.id)}>
                            {o.formName}
                          </button>{' '}
                          <span className="muted small">{fmtDate(o.createdAt)}</span> <StatusBadge status={o.status} />
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
              <div className="muted small drawer-id">
                ID: {lead.id}
                {lead.statusChangedAt ? ` · ${statusLabel(lead.status)} since ${fmtDate(lead.statusChangedAt)}` : ''}
              </div>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
