import { useState } from 'react';
import { Navigate, NavLink, Outlet, useNavigate } from 'react-router';
import { api, errorMessage } from '../api';
import { homePath, useAuth } from '../auth';
import type { Permission } from '../types';

const WORK_NAV: { to: string; label: string; permission: Permission }[] = [
  { to: '/forms', label: 'Forms', permission: 'forms.view' },
  { to: '/responses', label: 'Responses', permission: 'responses.view' },
  { to: '/webhooks', label: 'Webhooks', permission: 'webhooks.view' },
  { to: '/domains', label: 'Domains', permission: 'domains.view' },
];

const COMPANY_NAV: { to: string; label: string; permission?: Permission }[] = [
  { to: '/team', label: 'Team', permission: 'team.view' },
  { to: '/roles', label: 'Roles', permission: 'team.view' },
  { to: '/activity', label: 'Activity log', permission: 'audit.view' },
  { to: '/company', label: 'Company settings' },
];

function CompanySwitcher() {
  const { me, setMe } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  if (!me?.org) return null;
  const others = me.companies.filter((c) => c.id !== me.org!.id);

  async function switchTo(id: string) {
    setError('');
    try {
      const next = await api.switchCompany(id);
      setMe(next);
      setOpen(false);
      navigate(homePath(next));
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="popover-wrap company-switch">
      <button className="company-btn" onClick={() => setOpen(!open)} disabled={!others.length} aria-expanded={open} title={others.length ? 'Switch company' : undefined}>
        <span className="company-avatar">{me.org.name.slice(0, 1).toUpperCase()}</span>
        <span className="grow">
          <span className="company-name">{me.org.name}</span>
          <span className="company-role">{me.role?.name}</span>
        </span>
        {others.length > 0 && <span className="muted">▾</span>}
      </button>
      {open && (
        <div className="popover">
          <div className="popover-title">Switch company</div>
          {others.map((c) => (
            <button key={c.id} className="menu-item" onClick={() => switchTo(c.id)} disabled={c.suspended}>
              <strong>{c.name}</strong>
              <span className="muted small">
                {c.role}
                {c.suspended ? ' · suspended' : ''}
              </span>
            </button>
          ))}
          {error && <div className="text-danger small">{error}</div>}
        </div>
      )}
    </div>
  );
}

function VerifyBanner() {
  const { me } = useAuth();
  const [state, setState] = useState<'idle' | 'sent' | string>('idle');
  if (!me || me.user.emailVerified) return null;
  return (
    <div className="verify-banner">
      Please confirm your email address ({me.user.email}). We sent you a link.{' '}
      {state === 'sent' ? (
        <strong>Sent again. Check your inbox.</strong>
      ) : (
        <button
          className="link-btn"
          onClick={() =>
            api
              .resendVerification()
              .then(() => setState('sent'))
              .catch((e) => setState(errorMessage(e)))
          }
        >
          Resend email
        </button>
      )}
      {state !== 'idle' && state !== 'sent' && <span className="text-danger"> {state}</span>}
    </div>
  );
}

export function Layout() {
  const { me, logout, can } = useAuth();
  const navigate = useNavigate();
  if (!me) return null;
  // Platform admins without a company still get the admin area.
  const inAdminOnly = !me.org;
  if (inAdminOnly && !me.user.isPlatformAdmin) return <Navigate to="/no-company" replace />;

  const work = WORK_NAV.filter((n) => can(n.permission));
  const company = COMPANY_NAV.filter((n) => !n.permission || can(n.permission));

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">F</span>
          FormFlow
        </div>
        <CompanySwitcher />
        {me.org && (
          <nav className="nav">
            {work.map((n) => (
              <NavLink key={n.to} to={n.to}>
                {n.label}
              </NavLink>
            ))}
          </nav>
        )}
        {me.org && (
          <>
            <div className="nav-heading">Company</div>
            <nav className="nav">
              {company.map((n) => (
                <NavLink key={n.to} to={n.to}>
                  {n.label}
                </NavLink>
              ))}
            </nav>
          </>
        )}
        {me.user.isPlatformAdmin && (
          <>
            <div className="nav-heading">Platform</div>
            <nav className="nav">
              <NavLink to="/admin">Platform admin</NavLink>
            </nav>
          </>
        )}
        <div className="sidebar-foot">
          <NavLink to="/account" className="user-link">
            <div className="user-name">{me.user.name}</div>
            <div className="user-email">{me.user.email}</div>
          </NavLink>
          <button
            className="btn btn-ghost btn-sm"
            onClick={async () => {
              await logout();
              navigate('/login');
            }}
          >
            Sign out
          </button>
        </div>
      </aside>
      <main className="main">
        <VerifyBanner />
        <Outlet />
      </main>
    </div>
  );
}
