import type { Me, Role } from './types';

/**
 * Mirrors the server's escalation rule so the UI only offers what will work:
 * you can assign (or manage someone holding) a role only if you have every permission it has,
 * and only owners can touch the Owner role. The server enforces this regardless.
 */
export function canGrantRole(me: Me | null, role: Pick<Role, 'isOwner' | 'permissions'>): boolean {
  if (!me?.role) return false;
  if (me.role.isOwner) return true;
  if (role.isOwner) return false;
  return role.permissions.every((p) => me.permissions.includes(p));
}

export function timeAgo(iso: string | null): string {
  if (!iso) return 'Never';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'Just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 30 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });
}
