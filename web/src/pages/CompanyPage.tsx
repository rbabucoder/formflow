import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { api, errorMessage } from '../api';
import { homePath, useAuth } from '../auth';
import type { AuditEntry, CompanyInfo } from '../types';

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
  'webhook.tested': 'sent a test webhook',
  'webhook.redelivered': 'redelivered a webhook',
  'webhook.retried_failed': 'retried failed webhooks',
  'responses.viewed': 'viewed responses',
  'responses.webhook_resent': 'resent responses to webhooks',
  'domain.updated': 'changed a domain',
  'domain.verify_failed': 'tried to verify a domain (failed)',
  'access.denied': 'was denied access',
  'request.other': 'made a change',
  'auth.login': 'signed in',
  'auth.login_failed': 'failed to sign in',
  'auth.login_blocked': 'was blocked from signing in',
  'auth.locked': 'got locked out (too many wrong passwords)',
  'auth.logout': 'signed out',
  'auth.company_switched': 'switched company',
  'auth.reset_requested': 'asked for a password reset',
  'auth.password_reset': 'reset their password',
  'auth.password_changed': 'changed their password',
  'auth.email_verified': 'confirmed their email',
  'auth.verification_resent': 'asked for a new confirmation email',
  'auth.profile_updated': 'changed their name',
  'auth.session_revoked': 'signed out a device',
  'auth.sessions_revoked': 'signed out all other devices',
  'admin.viewed': 'admin: viewed',
};

export const actionLabel = (a: string) => ACTIONS[a] ?? a.replace(/[._]/g, ' ');

/** "Chrome · Windows" from a user-agent string; the full string stays in the tooltip. */
export function deviceLabel(ua: string | null | undefined): string {
  if (!ua) return '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl|node|python|axios|postman/i.test(ua) ? 'Script/API' : 'Other';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} · ${os}` : browser;
}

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
    case 'auth.company_switched':
      return `${s('from') || '—'} → ${s('to')}`;
    case 'auth.profile_updated':
      return `${s('from')} → ${s('to')}`;
    case 'auth.login_failed':
    case 'auth.login_blocked':
    case 'auth.reset_requested':
      return [s('reason'), s('attempt') && `attempt ${s('attempt')}`].filter(Boolean).join(' · ');
    case 'access.denied':
    case 'request.other':
    case 'admin.viewed':
    case 'responses.viewed':
      return [s('method'), s('path')].filter(Boolean).join(' ');
    default:
      return [s('name'), s('email'), s('hostname'), s('url'), s('form'), s('role'), s('count') && `${s('count')} items`].filter(Boolean).join(' · ');
  }
}
