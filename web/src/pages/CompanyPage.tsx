import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { api, errorMessage } from '../api';
import { homePath, useAuth } from '../auth';
import { timeAgo } from '../permissions';
import type { AuditEntry, CompanyInfo, Paged } from '../types';

export function CompanyPage() {
  const { me, can, refresh } = useAuth();
  const navigate = useNavigate();
  const [info, setInfo] = useState<CompanyInfo | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .company()
      .then((c) => {
        setInfo(c);
        setName(c.name);
      })
      .catch((e) => setError(errorMessage(e)));
  }, []);

  async function rename(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.renameCompany(name.trim());
      await refresh();
      setNotice('Company name saved.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function leave() {
    if (!window.confirm(`Leave ${me?.org?.name}? You'll lose access to its forms and responses until someone invites you again.`)) return;
    try {
      await api.leaveCompany();
      navigate(homePath(await refresh()), { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Company settings</h1>
          <p className="muted">Your role here: {me?.role?.name}</p>
        </div>
      </header>
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}

      <form className="card" onSubmit={rename}>
        <h3>Company profile</h3>
        <label className="stack" style={{ marginTop: 12 }}>
          <span className="lbl">Company name</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} disabled={!can('company.manage')} required minLength={2} maxLength={80} />
          {!can('company.manage') && <span className="hint">Only roles with "Company settings" can rename the company.</span>}
        </label>
        {info && (
          <dl className="kv">
            <div>
              <dt>Company ID</dt>
              <dd className="mono">{info.slug}</dd>
            </div>
            <div>
              <dt>Members</dt>
              <dd>{info.memberCount}</dd>
            </div>
            <div>
              <dt>Forms</dt>
              <dd>{info.formCount}</dd>
            </div>
            <div>
              <dt>Created</dt>
              <dd>{new Date(info.createdAt).toLocaleDateString(undefined, { dateStyle: 'long' })}</dd>
            </div>
          </dl>
        )}
        {can('company.manage') && (
          <button className="btn btn-primary" disabled={busy || name.trim() === info?.name} style={{ marginTop: 12 }}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        )}
      </form>

      <div className="card" style={{ marginTop: 16 }}>
        <h3>Leave company</h3>
        <p className="muted small">
          {me?.role?.isOwner ? 'If you are the only owner, make someone else an owner on the Team page first.' : 'You can be invited back later.'}
        </p>
        <button className="btn btn-danger" onClick={leave}>
          Leave {me?.org?.name}
        </button>
      </div>
    </div>
  );
}

const ACTIONS: Record<string, string> = {
  'company.created': 'created the company',
  'company.renamed': 'renamed the company',
  'member.joined': 'joined',
  'member.left': 'left the company',
  'member.removed': 'removed a member',
  'member.role_changed': "changed a member's role",
  'invite.sent': 'sent an invitation',
  'invite.resent': 'resent an invitation',
  'invite.cancelled': 'cancelled an invitation',
  'role.created': 'created a role',
  'role.updated': 'edited a role',
  'role.deleted': 'deleted a role',
  'form.created': 'created a form',
  'form.updated': 'edited a form',
  'form.published': 'published a form',
  'form.unpublished': 'paused a form',
  'form.duplicated': 'duplicated a form',
  'form.deleted': 'deleted a form',
  'response.deleted': 'deleted a response',
  'responses.deleted': 'deleted responses',
  'responses.exported': 'exported responses',
  'domain.added': 'added a domain',
  'domain.verified': 'verified a domain',
  'domain.removed': 'removed a domain',
  'webhook.created': 'added a webhook',
  'webhook.updated': 'edited a webhook',
  'webhook.deleted': 'deleted a webhook',
  'webhook.secret_rotated': 'rotated a webhook secret',
};

export const actionLabel = (a: string) => ACTIONS[a] ?? a.replace(/[._]/g, ' ');

/** One line of human-readable detail from an entry's metadata. */
export function auditDetail(e: AuditEntry): string {
  const m = e.meta as Record<string, unknown>;
  const s = (k: string) => (typeof m[k] === 'string' || typeof m[k] === 'number' ? String(m[k]) : '');
  switch (e.action) {
    case 'member.role_changed':
      return `${s('email')}: ${s('from')} → ${s('to')}`;
    case 'company.renamed':
    case 'admin.company_renamed':
      return `${s('from')} → ${s('to')}`;
    case 'role.updated': {
      const added = (m.added as string[] | undefined) ?? [];
      const removed = (m.removed as string[] | undefined) ?? [];
      return [s('name'), added.length ? `+ ${added.join(', ')}` : '', removed.length ? `− ${removed.join(', ')}` : ''].filter(Boolean).join('  ');
    }
    case 'responses.exported':
      return `${s('form')} · ${s('rows')} rows${s('format') ? ` · ${s('format').toUpperCase()}` : ''}`;
    default:
      return [s('name'), s('email'), s('hostname'), s('url'), s('form'), s('role'), s('count') && `${s('count')} items`].filter(Boolean).join(' · ');
  }
}

export function ActivityPage() {
  const [data, setData] = useState<Paged<AuditEntry> | null>(null);
  const [page, setPage] = useState(1);
  const [actor, setActor] = useState('');
  const [action, setAction] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api
      .companyAudit({ page, actor: actor.trim() || undefined, action: action || undefined })
      .then(setData)
      .catch((e) => setError(errorMessage(e)));
  }, [page, actor, action]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="page page-wide">
      <header className="page-head">
        <div>
          <h1>Activity log</h1>
          <p className="muted">Who changed what in your company. Kept for a year.</p>
        </div>
      </header>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="card no-pad">
        <div className="toolbar-row card-pad">
          <input className="input input-sm" placeholder="Filter by person (email)" value={actor} onChange={(e) => (setActor(e.target.value), setPage(1))} />
          <select className="input input-sm" value={action} onChange={(e) => (setAction(e.target.value), setPage(1))}>
            <option value="">All activity</option>
            <option value="form">Forms</option>
            <option value="response">Responses</option>
            <option value="member">Members</option>
            <option value="invite">Invitations</option>
            <option value="role">Roles</option>
            <option value="domain">Domains</option>
            <option value="webhook">Webhooks</option>
            <option value="company">Company</option>
          </select>
          <span className="grow" />
          {data && <span className="muted small">{data.total.toLocaleString()} entries</span>}
        </div>
        {!data && !error && <div className="muted card-pad">Loading…</div>}
        {data && data.items.length === 0 && <div className="muted card-pad">Nothing recorded yet.</div>}
        {data && data.items.length > 0 && (
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>What</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((e) => (
                <tr key={e.id}>
                  <td className="nowrap small" title={new Date(e.createdAt).toLocaleString()}>
                    {timeAgo(e.createdAt)}
                  </td>
                  <td className="small">{e.actorEmail}</td>
                  <td className="small strong">{actionLabel(e.action)}</td>
                  <td className="small muted">{auditDetail(e)}</td>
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
