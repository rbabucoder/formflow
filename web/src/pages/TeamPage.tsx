import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, errorMessage } from '../api';
import { useAuth } from '../auth';
import { CopyButton } from '../components/CopyButton';
import { canGrantRole, timeAgo } from '../permissions';
import type { Invite, Member, Role } from '../types';

export function TeamPage() {
  const { me, can } = useAuth();
  const canManage = can('team.manage');
  const [members, setMembers] = useState<Member[] | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [shareLink, setShareLink] = useState<{ email: string; url: string } | null>(null);
  const [q, setQ] = useState('');

  const load = useCallback(async () => {
    try {
      const [m, i, r] = await Promise.all([api.listMembers(), api.listInvites(), api.listRoles()]);
      setMembers(m.items);
      setInvites(i.items);
      setRoles(r.items);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const grantable = roles.filter((r) => canGrantRole(me, r));
  const roleById = new Map(roles.map((r) => [r.id, r]));

  async function act(fn: () => Promise<unknown>, success?: string) {
    setError('');
    setNotice('');
    try {
      await fn();
      if (success) setNotice(success);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  function afterInvite(inv: Invite, verb: string) {
    if (inv.inviteUrl) setShareLink({ email: inv.email, url: inv.inviteUrl });
    else setShareLink(null);
    setNotice(inv.emailSent ? `${verb} ${inv.email}.` : `Invitation created for ${inv.email}. Email isn't configured on this server, so share the link below.`);
  }

  const filtered = (members ?? []).filter((m) => !q || `${m.user.name} ${m.user.email} ${m.role.name}`.toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Team</h1>
          <p className="muted">
            People in {me?.org?.name} and what they can do. Permissions come from each person's <Link to="/roles">role</Link>.
          </p>
        </div>
      </header>

      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}
      {shareLink && (
        <div className="card share-card">
          <div className="lbl">Invitation link for {shareLink.email}</div>
          <div className="secret-row">
            <code className="code grow break">{shareLink.url}</code>
            <CopyButton text={shareLink.url} />
          </div>
          <p className="hint">Anyone with this link can join as this person, so send it only to them. It works once.</p>
        </div>
      )}

      {canManage && <InviteForm roles={grantable} onSent={(inv) => act(async () => afterInvite(inv, 'Invitation sent to'))} />}

      <div className="card no-pad">
        <div className="toolbar-row card-pad">
          <h3 className="grow">
            Members {members && <span className="muted">({members.length})</span>}
          </h3>
          <input className="input input-sm search" placeholder="Search name, email or role" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {members === null && !error && <div className="muted card-pad">Loading…</div>}
        {members && (
          <div className="scroll-x">
            <table className="table">
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Role</th>
                  <th>Last sign-in</th>
                  <th>Joined</th>
                  {canManage && <th className="actions" />}
                </tr>
              </thead>
              <tbody>
                {filtered.map((m) => {
                  const current = roleById.get(m.role.id);
                  const editable = canManage && !m.isYou && !!current && canGrantRole(me, current);
                  return (
                    <tr key={m.id}>
                      <td>
                        <div className="strong">
                          {m.user.name} {m.isYou && <span className="badge badge-blue">You</span>}
                          {m.user.disabled && <span className="badge badge-red">Disabled</span>}
                        </div>
                        <div className="muted small">
                          {m.user.email}
                          {!m.user.emailVerified && ' · email not verified'}
                        </div>
                      </td>
                      <td>
                        {editable ? (
                          <select
                            className="input input-sm"
                            value={m.role.id}
                            aria-label={`Role for ${m.user.name}`}
                            onChange={(e) => {
                              const role = roleById.get(e.target.value);
                              if (role && window.confirm(`Change ${m.user.name}'s role to ${role.name}?`)) {
                                void act(() => api.changeMemberRole(m.id, role.id), `${m.user.name} is now ${role.name}.`);
                              }
                            }}
                          >
                            {grantable.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.name}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className={`badge ${m.role.isOwner ? 'badge-amber' : 'badge-gray'}`}>{m.role.name}</span>
                        )}
                      </td>
                      <td className="muted small nowrap">{timeAgo(m.user.lastLoginAt)}</td>
                      <td className="muted small nowrap">{new Date(m.joinedAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}</td>
                      {canManage && (
                        <td className="actions">
                          {editable && (
                            <button
                              className="btn btn-danger btn-sm"
                              onClick={() => {
                                if (window.confirm(`Remove ${m.user.name} from ${me?.org?.name}? They lose access immediately.`)) {
                                  void act(() => api.removeMember(m.id), `${m.user.name} was removed.`);
                                }
                              }}
                            >
                              Remove
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {invites.length > 0 && (
        <>
          <div className="section-title">Pending invitations</div>
          <div className="card no-pad">
            <table className="table">
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Expires</th>
                  {canManage && <th className="actions" />}
                </tr>
              </thead>
              <tbody>
                {invites.map((i) => {
                  const role = roleById.get(i.role.id);
                  const allowed = canManage && !!role && canGrantRole(me, role);
                  return (
                    <tr key={i.id}>
                      <td className="strong">{i.email}</td>
                      <td>
                        <span className="badge badge-gray">{i.role.name}</span>
                      </td>
                      <td className="small nowrap">{i.expired ? <span className="badge badge-red">Expired</span> : new Date(i.expiresAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}</td>
                      {canManage && (
                        <td className="actions">
                          {allowed && (
                            <button className="btn btn-secondary btn-sm" onClick={() => act(async () => afterInvite(await api.resendInvite(i.id), 'New invitation sent to'))}>
                              {i.expired ? 'Renew' : 'Resend'}
                            </button>
                          )}
                          <button
                            className="btn btn-ghost btn-sm"
                            onClick={() => window.confirm(`Cancel the invitation for ${i.email}?`) && act(() => api.cancelInvite(i.id), 'Invitation cancelled.')}
                          >
                            Cancel
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function InviteForm({ roles, onSent }: { roles: Role[]; onSent: (inv: Invite) => void }) {
  const [email, setEmail] = useState('');
  const [roleId, setRoleId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fallback = roles.find((r) => r.name === 'Viewer') ?? roles.find((r) => !r.isOwner) ?? roles[0];
  const selected = roles.find((r) => r.id === roleId) ?? fallback;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      const emails = email
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const addr of emails) onSent(await api.invite(addr, selected.id));
      setEmail('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card invite-form" onSubmit={submit}>
      <h3>Invite people</h3>
      <div className="invite-row">
        <label className="grow">
          <span className="lbl">Email address</span>
          <input className="input" type="text" inputMode="email" placeholder="name@company.com (separate several with commas)" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label>
          <span className="lbl">Role</span>
          <select className="input" value={selected?.id ?? ''} onChange={(e) => setRoleId(e.target.value)}>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        <button className="btn btn-primary" disabled={busy || !selected}>
          {busy ? 'Sending…' : 'Send invite'}
        </button>
      </div>
      {selected && <p className="hint block">{selected.description || `${selected.permissions.length} permissions`}</p>}
      {error && <div className="alert alert-error">{error}</div>}
    </form>
  );
}
