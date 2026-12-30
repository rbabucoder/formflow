import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { api, errorMessage } from '../api';
import { useAuth } from '../auth';
import { CopyButton } from '../components/CopyButton';
import { timeAgo } from '../permissions';
import type { AdminCompany, AdminCompanyDetail, AdminStats, AdminUser, AuditEntry, Invite, Paged } from '../types';
import { actionLabel, auditDetail, deviceLabel } from './CompanyPage';
import { CompanyDomains } from './DomainsPage';

type Tab = 'companies' | 'users';

export function AdminPage() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'users' ? 'users' : 'companies';
  const [stats, setStats] = useState<AdminStats | null>(null);

  const loadStats = useCallback(() => {
    api.adminStats().then(setStats).catch(() => undefined);
  }, []);
  useEffect(loadStats, [loadStats]);

  return (
    <div className="page page-wide">
      <header className="page-head">
        <div>
          <h1>Platform admin</h1>
          <p className="muted">Customer companies and accounts. Companies' forms and leads stay private to them.</p>
        </div>
      </header>
      {stats && (
        <div className="stats">
          <div className="stat">
            <span className="stat-label">Companies</span>
            <span className="stat-value">{stats.companies}</span>
            {stats.suspended > 0 && <span className="muted small">{stats.suspended} suspended</span>}
          </div>
          <div className="stat">
            <span className="stat-label">Users</span>
            <span className="stat-value">{stats.users}</span>
          </div>
          <div className="stat">
            <span className="stat-label">Forms</span>
            <span className="stat-value">{stats.forms}</span>
          </div>
          <div className="stat">
            <span className="stat-label">Responses (30 days)</span>
            <span className="stat-value">{stats.responses30d.toLocaleString()}</span>
          </div>
        </div>
      )}
      <div className="tabs">
        {(['companies', 'users'] as Tab[]).map((t) => (
          <button key={t} className={`tab${tab === t ? ' active' : ''}`} onClick={() => setParams({ tab: t })}>
            {t[0]!.toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>
      {tab === 'companies' && <CompaniesTab onChange={loadStats} />}
      {tab === 'users' && <UsersTab onChange={loadStats} />}
    </div>
  );
}

function InviteLink({ invite }: { invite: Invite }) {
  if (!invite.inviteUrl) return <div className="alert alert-success">Invitation emailed to {invite.email}.</div>;
  return (
    <div className="card share-card">
      <div className="lbl">Email isn't configured. Send this owner invitation link to {invite.email}:</div>
      <div className="secret-row">
        <code className="code grow break">{invite.inviteUrl}</code>
        <CopyButton text={invite.inviteUrl} />
      </div>
    </div>
  );
}

function Pager({ data, page, setPage }: { data: Paged<unknown> | null; page: number; setPage: (p: number) => void }) {
  if (!data) return null;
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  if (pages <= 1) return null;
  return (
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
  );
}

function CompaniesTab({ onChange }: { onChange: () => void }) {
  const [data, setData] = useState<Paged<AdminCompany> | null>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<Invite | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .adminCompanies({ q: q.trim() || undefined, status: status || undefined, page })
      .then(setData)
      .catch((e) => setError(errorMessage(e)));
  }, [q, status, page]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <>
      {error && <div className="alert alert-error">{error}</div>}
      {created && <InviteLink invite={created} />}
      {creating && (
        <CreateCompany
          onCancel={() => setCreating(false)}
          onCreated={(inv) => {
            setCreating(false);
            setCreated(inv);
            load();
            onChange();
          }}
        />
      )}
      <div className="card no-pad">
        <div className="toolbar-row card-pad">
          <input className="input input-sm search" placeholder="Search company or member email" value={q} onChange={(e) => (setQ(e.target.value), setPage(1))} />
          <select className="input input-sm" value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))}>
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
          </select>
          <span className="grow" />
          {!creating && (
            <button className="btn btn-primary btn-sm" onClick={() => (setCreating(true), setCreated(null))}>
              + New company
            </button>
          )}
        </div>
        {data && data.items.length === 0 && <div className="muted card-pad">No companies found.</div>}
        {data && data.items.length > 0 && (
          <div className="scroll-x">
            <table className="table table-hover">
              <thead>
                <tr>
                  <th>Company</th>
                  <th>Owner</th>
                  <th className="num">Members</th>
                  <th className="num">Forms</th>
                  <th className="num">Responses</th>
                  <th>Status</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((c) => (
                  <tr key={c.id} onClick={() => setOpenId(c.id)} style={{ cursor: 'pointer' }}>
                    <td>
                      <div className="strong">{c.name}</div>
                      <div className="muted small mono">{c.slug}</div>
                    </td>
                    <td className="small">{c.owners.join(', ') || <span className="badge badge-amber">Invite pending</span>}</td>
                    <td className="num">
                      {c.memberCount}
                      {c.pendingInvites > 0 && <span className="muted small"> +{c.pendingInvites}</span>}
                    </td>
                    <td className="num">{c.formCount}</td>
                    <td className="num">{c.responseCount.toLocaleString()}</td>
                    <td>
                      <span className={`badge ${c.status === 'active' ? 'badge-green' : 'badge-red'}`}>{c.status === 'active' ? 'Active' : 'Suspended'}</span>
                    </td>
                    <td className="muted small nowrap">{new Date(c.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <Pager data={data} page={page} setPage={setPage} />
      {openId && (
        <CompanyDrawer
          id={openId}
          onClose={() => setOpenId(null)}
          onChanged={() => {
            load();
            onChange();
          }}
        />
      )}
    </>
  );
}

function CreateCompany({ onCancel, onCreated }: { onCancel: () => void; onCreated: (invite: Invite) => void }) {
  const [name, setName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onCreated((await api.adminCreateCompany(name.trim(), ownerEmail.trim())).invite);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card invite-form" onSubmit={submit}>
      <h3>New customer company</h3>
      <p className="muted small">The company starts with Owner, Admin, Editor and Viewer roles. The owner gets an invitation email and sets their own password.</p>
      <div className="invite-row">
        <label className="grow">
          <span className="lbl">Company name</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} placeholder="e.g. Sunrise Public School" autoFocus />
        </label>
        <label className="grow">
          <span className="lbl">Owner's email</span>
          <input className="input" type="email" value={ownerEmail} onChange={(e) => setOwnerEmail(e.target.value)} required placeholder="admin@school.edu" />
        </label>
        <button className="btn btn-primary" disabled={busy}>
          {busy ? 'Creating…' : 'Create & invite'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {error && <div className="alert alert-error">{error}</div>}
    </form>
  );
}

function CompanyDrawer({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const [c, setC] = useState<AdminCompanyDetail | null>(null);
  const [error, setError] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [invite, setInvite] = useState<Invite | null>(null);
  const [confirm, setConfirm] = useState('');

  const load = useCallback(() => {
    api
      .adminCompany(id)
      .then(setC)
      .catch((e) => setError(errorMessage(e)));
  }, [id]);
  useEffect(load, [load]);

  async function act(fn: () => Promise<unknown>) {
    setError('');
    try {
      await fn();
      load();
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="drawer drawer-wide" role="dialog" aria-modal="true" aria-label="Company" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <div className="muted small mono">{c?.slug}</div>
            <h2>{c?.name ?? 'Loading…'}</h2>
            {c && (
              <span className={`badge ${c.status === 'active' ? 'badge-green' : 'badge-red'}`}>{c.status === 'active' ? 'Active' : 'Suspended'}</span>
            )}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="drawer-body">
          {error && <div className="alert alert-error">{error}</div>}
          {c && (
            <>
              <dl className="kv">
                <div>
                  <dt>Created</dt>
                  <dd>{new Date(c.createdAt).toLocaleString()}</dd>
                </div>
                <div>
                  <dt>Usage</dt>
                  <dd>
                    {c.formCount} forms · {c.domainCount} domains · {c.roleCount} roles
                  </dd>
                </div>
              </dl>

              <div className="section-title">Domains</div>
              <CompanyDomains companyId={c.id} companyName={c.name} />

              <div className="section-title">Activity</div>
              <ActivityList companyId={c.id} compact />

              <div className="section-title">Members ({c.members.length})</div>
              {c.members.length === 0 && <p className="muted small">Nobody has joined yet.</p>}
              <table className="table">
                <tbody>
                  {c.members.map((m) => (
                    <tr key={m.id}>
                      <td>
                        <div className="strong">
                          {m.user.name} {m.user.disabled && <span className="badge badge-red">Disabled</span>}
                        </div>
                        <div className="muted small">{m.user.email}</div>
                      </td>
                      <td>
                        <span className={`badge ${m.isOwner ? 'badge-amber' : 'badge-gray'}`}>{m.role}</span>
                      </td>
                      <td className="muted small nowrap">{timeAgo(m.user.lastLoginAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {c.invites.length > 0 && (
                <>
                  <div className="section-title">Pending invitations</div>
                  <table className="table">
                    <tbody>
                      {c.invites.map((i) => (
                        <tr key={i.id}>
                          <td>{i.email}</td>
                          <td className="small">{i.role}</td>
                          <td className="small">{i.expired ? <span className="badge badge-red">Expired</span> : `until ${new Date(i.expiresAt).toLocaleDateString()}`}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}

              <div className="section-title">Invite an owner</div>
              <form
                className="row-gap"
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(async () => {
                    setInvite(await api.adminInviteOwner(c.id, ownerEmail.trim()));
                    setOwnerEmail('');
                  });
                }}
              >
                <input className="input grow" type="email" placeholder="owner@company.com" value={ownerEmail} onChange={(e) => setOwnerEmail(e.target.value)} required />
                <button className="btn btn-secondary">Send invite</button>
              </form>
              <p className="hint">Use this if the owner left or never accepted. Re-inviting the same email replaces the old link.</p>
              {invite && <InviteLink invite={invite} />}

              <div className="section-title">Access</div>
              {c.status === 'active' ? (
                <>
                  <p className="muted small">Suspending signs nobody out of other companies, but blocks this company's dashboard and stops its forms from accepting responses.</p>
                  <button className="btn btn-danger" onClick={() => window.confirm(`Suspend ${c.name}?`) && act(() => api.adminUpdateCompany(c.id, { status: 'suspended' }))}>
                    Suspend company
                  </button>
                </>
              ) : (
                <button className="btn btn-primary" onClick={() => act(() => api.adminUpdateCompany(c.id, { status: 'active' }))}>
                  Restore access
                </button>
              )}

              <div className="section-title text-danger">Delete permanently</div>
              <p className="muted small">
                Deletes the company with all its forms, responses, domains, webhooks and roles. This cannot be undone. Type <strong>{c.name}</strong> to confirm.
              </p>
              <div className="row-gap">
                <input className="input grow" value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder={c.name} />
                <button
                  className="btn btn-danger"
                  disabled={confirm.trim() !== c.name}
                  onClick={() =>
                    act(async () => {
                      await api.adminDeleteCompany(c.id, confirm);
                      onClose();
                    })
                  }
                >
                  Delete
                </button>
              </div>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}

function UsersTab({ onChange }: { onChange: () => void }) {
  const { me } = useAuth();
  const [data, setData] = useState<Paged<AdminUser> | null>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(() => {
    api
      .adminUsers({ q: q.trim() || undefined, status: status || undefined, page })
      .then(setData)
      .catch((e) => setError(errorMessage(e)));
  }, [q, status, page]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  async function act(fn: () => Promise<unknown>, success: string) {
    setError('');
    setNotice('');
    try {
      await fn();
      setNotice(success);
      load();
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <>
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}
      <div className="card no-pad">
        <div className="toolbar-row card-pad">
          <input className="input input-sm search" placeholder="Search name or email" value={q} onChange={(e) => (setQ(e.target.value), setPage(1))} />
          <select className="input input-sm" value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))}>
            <option value="">All users</option>
            <option value="active">Active</option>
            <option value="disabled">Disabled</option>
          </select>
        </div>
        {data && (
          <div className="scroll-x">
            <table className="table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Companies</th>
                  <th>Last sign-in</th>
                  <th className="actions" />
                </tr>
              </thead>
              <tbody>
                {data.items.map((u) => {
                  const self = u.id === me?.user.id;
                  return (
                    <tr key={u.id}>
                      <td>
                        <div className="strong">
                          {u.name} {u.isPlatformAdmin && <span className="badge badge-blue">Admin</span>}
                          {u.status === 'disabled' && <span className="badge badge-red">Disabled</span>}
                          {u.locked && <span className="badge badge-amber">Locked</span>}
                        </div>
                        <div className="muted small">
                          {u.email}
                          {!u.emailVerified && ' · not verified'}
                        </div>
                      </td>
                      <td className="small">{u.companies.map((c) => `${c.name} (${c.role})`).join(', ') || <span className="muted">None</span>}</td>
                      <td className="muted small nowrap">{timeAgo(u.lastLoginAt)}</td>
                      <td className="actions">
                        {!self && (
                          <div className="popover-wrap">
                            <UserActions
                              user={u}
                              onAct={(fn, msg) => act(fn, msg)}
                            />
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <Pager data={data} page={page} setPage={setPage} />
    </>
  );
}

function UserActions({ user: u, onAct }: { user: AdminUser; onAct: (fn: () => Promise<unknown>, msg: string) => void }) {
  const [open, setOpen] = useState(false);
  const run = (fn: () => Promise<unknown>, msg: string, ask?: string) => {
    setOpen(false);
    if (!ask || window.confirm(ask)) onAct(fn, msg);
  };
  return (
    <>
      <button className="btn btn-secondary btn-sm" onClick={() => setOpen(!open)} aria-expanded={open}>
        Actions ▾
      </button>
      {open && (
        <div className="popover popover-right">
          <button className="menu-item" onClick={() => run(() => api.adminSendReset(u.id), `Password reset email sent to ${u.email}.`)}>
            Send password reset email
          </button>
          {u.locked && (
            <button className="menu-item" onClick={() => run(() => api.adminUnlockUser(u.id), `${u.email} unlocked.`)}>
              Unlock sign-in
            </button>
          )}
          {u.status === 'active' ? (
            <button className="menu-item text-danger" onClick={() => run(() => api.adminUpdateUser(u.id, { status: 'disabled' }), `${u.email} disabled and signed out.`, `Disable ${u.email}? They are signed out everywhere and can't sign in.`)}>
              Disable account
            </button>
          ) : (
            <button className="menu-item" onClick={() => run(() => api.adminUpdateUser(u.id, { status: 'active' }), `${u.email} enabled.`)}>
              Enable account
            </button>
          )}
          <button
            className="menu-item"
            onClick={() =>
              run(
                () => api.adminUpdateUser(u.id, { isPlatformAdmin: !u.isPlatformAdmin }),
                u.isPlatformAdmin ? `${u.email} is no longer a platform admin.` : `${u.email} is now a platform admin.`,
                u.isPlatformAdmin ? undefined : `Make ${u.email} a platform admin? They'll be able to manage every company and user.`,
              )
            }
          >
            {u.isPlatformAdmin ? 'Remove platform admin' : 'Make platform admin'}
          </button>
        </div>
      )}
    </>
  );
}

/** Activity log for the whole platform, or for one company when companyId is given (the company drawer). */
function ActivityList({ companyId, compact = false }: { companyId?: string; compact?: boolean }) {
  const [data, setData] = useState<Paged<AuditEntry> | null>(null);
  const [scope, setScope] = useState<'platform' | 'all'>('platform');
  const [page, setPage] = useState(1);
  const [actor, setActor] = useState('');
  const [action, setAction] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const t = setTimeout(() => {
      api
        .adminAudit({ page, scope, companyId, actor: actor.trim() || undefined, action: action || undefined, pageSize: compact ? 20 : undefined })
        .then(setData)
        .catch((e) => setError(errorMessage(e)));
    }, 250);
    return () => clearTimeout(t);
  }, [page, scope, companyId, compact, actor, action]);
  const showCompany = !companyId && scope === 'all';

  return (
    <>
      {error && <div className="alert alert-error">{error}</div>}
      <div className={compact ? '' : 'card no-pad'}>
        <div className={compact ? 'toolbar-row' : 'toolbar-row card-pad'}>
          {!companyId && (
          <div className="seg">
            <button className={scope === 'platform' ? 'on' : ''} onClick={() => (setScope('platform'), setPage(1))}>
              Platform & sign-ins
            </button>
            <button className={scope === 'all' ? 'on' : ''} onClick={() => (setScope('all'), setPage(1))}>
              Everything
            </button>
          </div>
          )}
          <input className="input input-sm" placeholder="Filter by person (email)" value={actor} onChange={(e) => (setActor(e.target.value), setPage(1))} />
          <select className="input input-sm" value={action} onChange={(e) => (setAction(e.target.value), setPage(1))}>
            <option value="">All activity</option>
            <option value="auth.">Sign-ins & accounts</option>
            <option value="auth.login_failed">Failed sign-ins</option>
            <option value="admin.">Platform admin actions</option>
            <option value="access.">Access denied</option>
            <option value="responses.viewed">Responses viewed</option>
            <option value="responses.exported">Responses exported</option>
            <option value="form">Forms</option>
            <option value="member">Members</option>
            <option value="role">Roles</option>
            <option value="domain">Domains</option>
            <option value="webhook">Webhooks</option>
          </select>
          <span className="grow" />
          {data && <span className="muted small">{data.total.toLocaleString()} entries</span>}
        </div>
        {data && data.items.length === 0 && <p className="muted small">Nothing recorded yet.</p>}
        {data && data.items.length > 0 && (
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                {showCompany && <th>Company</th>}
                <th>Who</th>
                <th>What</th>
                <th>Details</th>
                <th>IP / device</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((e) => (
                <tr key={e.id}>
                  <td className="small nowrap" title={new Date(e.createdAt).toLocaleString()}>
                    {timeAgo(e.createdAt)}
                  </td>
                  {showCompany && <td className="small">{e.company ?? (e.orgId ? <span className="muted">deleted</span> : <span className="muted">platform</span>)}</td>}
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
      <Pager data={data} page={page} setPage={setPage} />
    </>
  );
}
