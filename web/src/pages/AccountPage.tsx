import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../api';
import { useAuth } from '../auth';
import { timeAgo } from '../permissions';
import type { SessionInfo } from '../types';

/** "Chrome on Windows" from a user-agent string (good enough to recognise your own devices). */
function deviceName(ua: string | null): string {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

export function AccountPage() {
  const { me, setMe } = useAuth();
  const [name, setName] = useState(me?.user.name ?? '');
  const [profileMsg, setProfileMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState('');
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [sessionErr, setSessionErr] = useState('');

  const loadSessions = useCallback(() => {
    api
      .listSessions()
      .then((r) => setSessions(r.items))
      .catch((e) => setSessionErr(errorMessage(e)));
  }, []);
  useEffect(loadSessions, [loadSessions]);

  async function saveProfile(e: FormEvent) {
    e.preventDefault();
    setBusy('profile');
    try {
      setMe(await api.updateProfile(name.trim()));
      setProfileMsg({ ok: true, text: 'Saved.' });
    } catch (err) {
      setProfileMsg({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy('');
    }
  }

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    if (pw.next !== pw.confirm) return setPwMsg({ ok: false, text: "The new passwords don't match" });
    setBusy('pw');
    try {
      const r = await api.changePassword(pw.current, pw.next);
      setPw({ current: '', next: '', confirm: '' });
      setPwMsg({ ok: true, text: `Password changed.${r.signedOut ? ` Signed out ${r.signedOut} other session${r.signedOut === 1 ? '' : 's'}.` : ''}` });
      loadSessions();
    } catch (err) {
      setPwMsg({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy('');
    }
  }

  async function revoke(fn: () => Promise<unknown>) {
    setSessionErr('');
    try {
      await fn();
      loadSessions();
    } catch (err) {
      setSessionErr(errorMessage(err));
    }
  }

  if (!me) return null;
  const others = sessions?.filter((s) => !s.current).length ?? 0;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Your account</h1>
          <p className="muted">
            {me.user.email} {me.user.emailVerified ? <span className="badge badge-green">Verified</span> : <span className="badge badge-amber">Email not verified</span>}
            {me.user.isPlatformAdmin && <span className="badge badge-blue">Platform admin</span>}
          </p>
        </div>
      </header>

      <div className="two-col">
        <form className="card" onSubmit={saveProfile}>
          <h3>Profile</h3>
          <label className="stack" style={{ marginTop: 12 }}>
            <span className="lbl">Name</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoComplete="name" />
          </label>
          <label className="stack">
            <span className="lbl">Email</span>
            <input className="input" value={me.user.email} disabled />
            <span className="hint">Ask your company admin or support to change it.</span>
          </label>
          {profileMsg && <div className={`alert ${profileMsg.ok ? 'alert-success' : 'alert-error'}`}>{profileMsg.text}</div>}
          <button className="btn btn-primary" disabled={busy === 'profile' || name.trim() === me.user.name}>
            Save
          </button>
        </form>

        <form className="card" onSubmit={changePassword}>
          <h3>Change password</h3>
          <label className="stack" style={{ marginTop: 12 }}>
            <span className="lbl">Current password</span>
            <input className="input" type="password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} required autoComplete="current-password" />
          </label>
          <label className="stack">
            <span className="lbl">New password</span>
            <input className="input" type="password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} required minLength={10} maxLength={200} autoComplete="new-password" />
            <span className="hint">At least 10 characters. Other devices will be signed out.</span>
          </label>
          <label className="stack">
            <span className="lbl">Confirm new password</span>
            <input className="input" type="password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} required autoComplete="new-password" />
          </label>
          {pwMsg && <div className={`alert ${pwMsg.ok ? 'alert-success' : 'alert-error'}`}>{pwMsg.text}</div>}
          <button className="btn btn-primary" disabled={busy === 'pw'}>
            {busy === 'pw' ? 'Saving…' : 'Change password'}
          </button>
        </form>
      </div>

      <div className="card no-pad" style={{ marginTop: 16 }}>
        <div className="toolbar-row card-pad">
          <h3 className="grow">Where you're signed in</h3>
          {others > 0 && (
            <button className="btn btn-secondary btn-sm" onClick={() => window.confirm('Sign out every other device?') && revoke(() => api.revokeOtherSessions())}>
              Sign out other sessions
            </button>
          )}
        </div>
        {sessionErr && <div className="alert alert-error card-pad">{sessionErr}</div>}
        {sessions && (
          <table className="table">
            <tbody>
              {sessions.map((s) => (
                <tr key={s.id}>
                  <td>
                    <div className="strong">
                      {deviceName(s.userAgent)} {s.current && <span className="badge badge-green">This device</span>}
                    </div>
                    <div className="muted small">
                      {s.ip ?? 'Unknown IP'} · signed in {new Date(s.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}
                    </div>
                  </td>
                  <td className="muted small nowrap">Active {timeAgo(s.lastSeenAt).toLowerCase()}</td>
                  <td className="actions">
                    {!s.current && (
                      <button className="btn btn-ghost btn-sm" onClick={() => revoke(() => api.revokeSession(s.id))}>
                        Sign out
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {me.companies.length > 0 && (
        <>
          <div className="section-title">Your companies</div>
          <div className="card no-pad">
            <table className="table">
              <tbody>
                {me.companies.map((c) => (
                  <tr key={c.id}>
                    <td className="strong">
                      {c.name} {c.id === me.org?.id && <span className="badge badge-blue">Current</span>}
                      {c.suspended && <span className="badge badge-red">Suspended</span>}
                    </td>
                    <td className="muted small">{c.role}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
