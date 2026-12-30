import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { api, SESSION_EXPIRED_EVENT } from './api';
import type { Me, Permission } from './types';

interface AuthState {
  me: Me | null;
  loading: boolean;
  /** Reloads the signed-in user, company and permissions from the server. */
  refresh: () => Promise<Me | null>;
  setMe: (me: Me | null) => void;
  logout: () => Promise<void>;
  /** UI hint only: the server checks every permission again. */
  can: (permission: Permission) => boolean;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const next = await api.me();
      setMe(next);
      return next;
    } catch {
      setMe(null);
      return null;
    }
  }, []);

  useEffect(() => {
    refresh().finally(() => setLoading(false));
    // Any API call that finds the session gone (expired, signed out elsewhere, account disabled) lands here.
    const onExpired = () => setMe(null);
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, [refresh]);

  const logout = useCallback(async () => {
    await api.logout().catch(() => undefined);
    setMe(null);
  }, []);

  const can = useCallback((p: Permission) => !!me?.org && me.permissions.includes(p), [me]);

  const value = useMemo(() => ({ me, loading, refresh, setMe, logout, can }), [me, loading, refresh, logout, can]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { me, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div className="page-center muted">Loading…</div>;
  if (!me) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return <>{children}</>;
}

/** Where to land after sign-in: the first page this user can actually open. */
export function homePath(me: Me | null): string {
  if (!me) return '/login';
  if (!me.org) return me.user.isPlatformAdmin ? '/admin' : '/no-company';
  const p = new Set(me.permissions);
  if (p.has('analytics.view')) return '/dashboard';
  if (p.has('responses.view')) return '/leads';
  if (p.has('forms.view')) return '/forms';
  if (p.has('responses.view')) return '/responses';
  if (p.has('webhooks.view')) return '/webhooks';
  if (p.has('team.view')) return '/team';
  return '/account';
}

/** Page guard: shows an explanation instead of a broken page when the role lacks a permission. */
export function RequirePermission({ permission, children }: { permission: Permission; children: ReactNode }) {
  const { me, can } = useAuth();
  if (!me?.org) return <Navigate to={homePath(me)} replace />;
  if (!can(permission)) {
    return (
      <div className="page">
        <div className="empty">
          <h3>You don't have access to this page</h3>
          <p className="muted">
            Your role in {me.org.name} is <strong>{me.role?.name}</strong>, which doesn't include this. Ask a company admin if you need it.
          </p>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}

export function RequirePlatformAdmin({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  if (!me?.user.isPlatformAdmin) return <Navigate to={homePath(me)} replace />;
  return <>{children}</>;
}
