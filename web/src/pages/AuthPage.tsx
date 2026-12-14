import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, errorMessage } from '../api';
import { homePath, useAuth } from '../auth';
import type { AuthConfig, InvitePreview } from '../types';

const PASSWORD_MIN = 10;

function AuthShell({ title, subtitle, children, onSubmit }: { title: string; subtitle?: ReactNode; children: ReactNode; onSubmit?: (e: FormEvent) => void }) {
  const body = (
    <>
      <div className="brand brand-lg">
        <span className="brand-mark">F</span>
        FormFlow
      </div>
      <h1>{title}</h1>
      {subtitle && <p className="muted">{subtitle}</p>}
      {children}
    </>
  );
  return (
    <div className="auth-wrap">
      {onSubmit ? (
        <form className="auth-card" onSubmit={onSubmit}>
          {body}
        </form>
      ) : (
        <div className="auth-card">{body}</div>
      )}
    </div>
  );
}

/** Only same-site paths are followed after sign-in (no open redirect via ?next=). */
function safeNext(next: string | null): string | null {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : null;
}

function useAuthConfig() {
  const [config, setConfig] = useState<AuthConfig | null>(null);
  useEffect(() => {
    api.authConfig().then(setConfig).catch(() => undefined);
  }, []);
  return config;
}

/** Quick client-side feedback; the server applies the real rules (common passwords, contains your email...). */
function strength(pw: string): { label: string; cls: string; pct: number } {
  if (!pw) return { label: '', cls: '', pct: 0 };
  let score = 0;
  if (pw.length >= PASSWORD_MIN) score++;
  if (pw.length >= 14) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  if (pw.length < PASSWORD_MIN) return { label: `Too short (min ${PASSWORD_MIN})`, cls: 'weak', pct: 15 };
  if (score <= 2) return { label: 'Fair', cls: 'fair', pct: 45 };
  if (score <= 3) return { label: 'Good', cls: 'good', pct: 75 };
  return { label: 'Strong', cls: 'strong', pct: 100 };
}

function PasswordField({ value, onChange, label = 'Password', autoComplete = 'new-password', showStrength = true }: { value: string; onChange: (v: string) => void; label?: string; autoComplete?: string; showStrength?: boolean }) {
  const [show, setShow] = useState(false);
  const s = strength(value);
  return (
    <label className="stack">
      <span className="lbl">{label}</span>
      <div className="pw-wrap">
        <input className="input" type={show ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} required autoComplete={autoComplete} maxLength={200} />
        <button type="button" className="pw-toggle" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'}>
          {show ? 'Hide' : 'Show'}
        </button>
      </div>
      {showStrength && (
        <>
          <div className="pw-meter" aria-hidden="true">
            <span className={`pw-${s.cls}`} style={{ width: `${s.pct}%` }} />
          </div>
          <span className="hint">{s.label || `At least ${PASSWORD_MIN} characters. A short sentence works well.`}</span>
        </>
      )}
    </label>
  );
}

export function LoginPage() {
  const { me, loading, refresh } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const config = useAuthConfig();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (!loading && me) return <Navigate to={safeNext(params.get('next')) ?? homePath(me)} replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api.login({ email, password });
      const next = await refresh();
      navigate(safeNext(params.get('next')) ?? homePath(next), { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Sign in" subtitle="Build forms once, embed them on any of your verified websites." onSubmit={onSubmit}>
      {params.get('reset') === '1' && <div className="alert alert-success">Password changed. Sign in with your new password.</div>}
      <label className="stack">
        <span className="lbl">Email</span>
        <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" autoFocus />
      </label>
      <label className="stack">
        <span className="lbl row-between">
          Password
          <Link to="/forgot-password" className="small">
            Forgot password?
          </Link>
        </span>
        <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
      </label>
      {error && <div className="alert alert-error">{error}</div>}
      <button className="btn btn-primary btn-block" disabled={busy}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
      {config?.signupEnabled && (
        <p className="muted small center">
          New company? <Link to="/register">Create an account</Link>
        </p>
      )}
    </AuthShell>
  );
}

export function RegisterPage() {
  const { me, loading, refresh } = useAuth();
  const navigate = useNavigate();
  const config = useAuthConfig();
  const [form, setForm] = useState({ name: '', company: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (!loading && me) return <Navigate to={homePath(me)} replace />;
  if (config && !config.signupEnabled) {
    return (
      <AuthShell title="Sign-up is invite-only" subtitle="Accounts are created by your company admin. Check your email for an invitation.">
        <Link className="btn btn-primary btn-block" to="/login">
          Back to sign in
        </Link>
      </AuthShell>
    );
  }

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api.register(form);
      navigate(homePath(await refresh()), { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Create your company account" subtitle="You'll be the owner and can invite your team afterwards." onSubmit={onSubmit}>
      <label className="stack">
        <span className="lbl">Your name</span>
        <input className="input" value={form.name} onChange={set('name')} required maxLength={80} autoComplete="name" autoFocus />
      </label>
      <label className="stack">
        <span className="lbl">Company / institution</span>
        <input className="input" value={form.company} onChange={set('company')} required minLength={2} maxLength={80} autoComplete="organization" />
      </label>
      <label className="stack">
        <span className="lbl">Work email</span>
        <input className="input" type="email" value={form.email} onChange={set('email')} required autoComplete="email" />
      </label>
      <PasswordField value={form.password} onChange={(password) => setForm({ ...form, password })} />
      {error && <div className="alert alert-error">{error}</div>}
      <button className="btn btn-primary btn-block" disabled={busy}>
        {busy ? 'Creating…' : 'Create account'}
      </button>
      <p className="muted small center">
        Already have an account? <Link to="/login">Sign in</Link>
      </p>
    </AuthShell>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      setSent((await api.forgotPassword(email)).message);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <AuthShell title="Check your email" subtitle={sent}>
        <p className="muted small">The link works once and expires in 1 hour. Didn't get it? Check spam, or try again in a few minutes.</p>
        <Link className="btn btn-secondary btn-block" to="/login">
          Back to sign in
        </Link>
      </AuthShell>
    );
  }
  return (
    <AuthShell title="Reset your password" subtitle="Enter your account email and we'll send you a reset link." onSubmit={onSubmit}>
      <label className="stack">
        <span className="lbl">Email</span>
        <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" autoFocus />
      </label>
      {error && <div className="alert alert-error">{error}</div>}
      <button className="btn btn-primary btn-block" disabled={busy}>
        {busy ? 'Sending…' : 'Send reset link'}
      </button>
      <p className="muted small center">
        <Link to="/login">Back to sign in</Link>
      </p>
    </AuthShell>
  );
}

export function ResetPasswordPage() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const { setMe } = useAuth();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (password !== confirm) return setError("The two passwords don't match");
    setError('');
    setBusy(true);
    try {
      await api.resetPassword(token, password);
      setMe(null); // every session was signed out
      navigate('/login?reset=1', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Choose a new password" subtitle="This signs you out on every other device." onSubmit={onSubmit}>
      <PasswordField value={password} onChange={setPassword} label="New password" />
      <PasswordField value={confirm} onChange={setConfirm} label="Confirm new password" showStrength={false} />
      {error && (
        <div className="alert alert-error">
          {error} {/expired|used|invalid/i.test(error) && <Link to="/forgot-password">Request a new link</Link>}
        </div>
      )}
      <button className="btn btn-primary btn-block" disabled={busy}>
        {busy ? 'Saving…' : 'Set new password'}
      </button>
    </AuthShell>
  );
}

export function VerifyEmailPage() {
  const { token = '' } = useParams();
  const { me, refresh } = useAuth();
  const [state, setState] = useState<'working' | 'ok' | string>('working');

  useEffect(() => {
    api
      .verifyEmail(token)
      .then(() => {
        setState('ok');
        void refresh();
      })
      .catch((err) => setState(errorMessage(err)));
  }, [token, refresh]);

  return (
    <AuthShell
      title={state === 'ok' ? 'Email confirmed' : state === 'working' ? 'Confirming…' : "Couldn't confirm your email"}
      subtitle={state === 'ok' ? 'Thanks! Your email address is verified.' : state === 'working' ? undefined : state}
    >
      {state !== 'working' && (
        <Link className="btn btn-primary btn-block" to={me ? homePath(me) : '/login'}>
          {me ? 'Continue to FormFlow' : 'Sign in'}
        </Link>
      )}
    </AuthShell>
  );
}

export function InvitePage() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const { refresh, logout } = useAuth();
  const [invite, setInvite] = useState<InvitePreview | null>(null);
  const [loadError, setLoadError] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .getInvite(token)
      .then(setInvite)
      .catch((err) => setLoadError(errorMessage(err)));
  }, [token]);

  async function accept(e?: FormEvent) {
    e?.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api.acceptInvite(token, invite?.accountExists ? {} : { name, password });
      navigate(homePath(await refresh()), { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <AuthShell title="Invitation not available" subtitle={loadError}>
        <Link className="btn btn-secondary btn-block" to="/login">
          Go to sign in
        </Link>
      </AuthShell>
    );
  }
  if (!invite) return <div className="page-center muted">Loading invitation…</div>;

  const subtitle = (
    <>
      {invite.invitedBy ? `${invite.invitedBy} invited you` : 'You are invited'} to join <strong>{invite.company}</strong> as <strong>{invite.role}</strong>.
    </>
  );
  const here = `/invite/${token}`;

  if (invite.accountExists) {
    const rightUser = invite.signedInAs === invite.email;
    return (
      <AuthShell title={`Join ${invite.company}`} subtitle={subtitle}>
        {rightUser ? (
          <>
            <p className="muted small">
              Signed in as <strong>{invite.signedInAs}</strong>.
            </p>
            {error && <div className="alert alert-error">{error}</div>}
            <button className="btn btn-primary btn-block" onClick={() => accept()} disabled={busy}>
              {busy ? 'Joining…' : `Join ${invite.company}`}
            </button>
          </>
        ) : (
          <>
            <p className="muted small">
              An account for <strong>{invite.email}</strong> already exists.
              {invite.signedInAs ? (
                <>
                  {' '}
                  You're signed in as <strong>{invite.signedInAs}</strong>, so switch accounts first.
                </>
              ) : (
                ' Sign in to accept.'
              )}
            </p>
            <button
              className="btn btn-primary btn-block"
              onClick={async () => {
                if (invite.signedInAs) await logout();
                navigate(`/login?next=${encodeURIComponent(here)}`);
              }}
            >
              Sign in as {invite.email}
            </button>
          </>
        )}
      </AuthShell>
    );
  }

  return (
    <AuthShell title={`Join ${invite.company}`} subtitle={subtitle} onSubmit={accept}>
      {invite.signedInAs && (
        <div className="alert alert-warn">You're signed in as {invite.signedInAs}. Accepting creates a separate account for {invite.email}.</div>
      )}
      <label className="stack">
        <span className="lbl">Email</span>
        <input className="input" value={invite.email} disabled />
      </label>
      <label className="stack">
        <span className="lbl">Your name</span>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoComplete="name" autoFocus />
      </label>
      <PasswordField value={password} onChange={setPassword} />
      {error && <div className="alert alert-error">{error}</div>}
      <button className="btn btn-primary btn-block" disabled={busy}>
        {busy ? 'Creating account…' : 'Create account and join'}
      </button>
      <p className="muted small center">Invitation expires {new Date(invite.expiresAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}</p>
    </AuthShell>
  );
}

/** Signed in, but not part of any (active) company. */
export function NoCompanyPage() {
  const { me, logout, refresh } = useAuth();
  const navigate = useNavigate();
  if (!me) return <Navigate to="/login" replace />;
  if (me.org) return <Navigate to={homePath(me)} replace />;
  return (
    <AuthShell
      title={me.suspendedOrg ? 'Company suspended' : 'No company yet'}
      subtitle={
        me.suspendedOrg
          ? `${me.suspendedOrg} has been suspended. Contact support to restore access.`
          : "Your account isn't part of any company. Ask your company admin to invite you, then open the link in the email."
      }
    >
      <p className="muted small">
        Signed in as <strong>{me.user.email}</strong>
      </p>
      {me.user.isPlatformAdmin && (
        <Link className="btn btn-primary btn-block" to="/admin">
          Open platform admin
        </Link>
      )}
      <div className="row-gap" style={{ marginTop: 10 }}>
        <button className="btn btn-secondary grow" onClick={() => refresh()}>
          Check again
        </button>
        <button
          className="btn btn-ghost grow"
          onClick={async () => {
            await logout();
            navigate('/login');
          }}
        >
          Sign out
        </button>
      </div>
    </AuthShell>
  );
}

