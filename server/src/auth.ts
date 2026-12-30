import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from './config.js';
import { prisma } from './db.js';
import { randomToken, sha256 } from './lib/crypto.js';
import { HttpError } from './lib/errors.js';
import { ALL_PERMISSIONS, OWNER_ROLE_KEY, PERMISSIONS, parsePermissions, type Permission } from './lib/permissions.js';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  isPlatformAdmin: boolean;
  emailVerified: boolean;
}

export interface AuthContext {
  user: AuthUser;
  sessionId: string;
  /** The company this session works in; null if the user has no active membership. */
  org: { id: string; name: string; slug: string } | null;
  membershipId: string | null;
  role: { id: string; name: string; isOwner: boolean } | null;
  permissions: ReadonlySet<Permission>;
  /** Set when the user's only companies are suspended, so the UI can explain why. */
  suspendedOrg: string | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser | null;
    auth: AuthContext | null;
    /** True once this request wrote an activity-log entry, so the catch-all hook doesn't add a second one. */
    audited: boolean;
  }
}

/** __Host- prefix in production: the browser only accepts it over HTTPS, for this exact host, path=/. */
export const SESSION_COOKIE = config.isProd ? '__Host-ff_sid' : 'ff_sid';

function cookieOptions() {
  return { httpOnly: true, sameSite: 'lax' as const, secure: config.isProd, path: '/' };
}

const HOUR = 60 * 60 * 1000;

export function clientIp(req: FastifyRequest): string {
  return req.ip;
}

/**
 * Opaque random token in an httpOnly cookie; only its SHA-256 is stored, so a database leak can't hijack sessions.
 * A new token is issued on every sign-in (no session fixation).
 */
export async function createSession(req: FastifyRequest, reply: FastifyReply, userId: string, orgId?: string | null): Promise<void> {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + config.SESSION_TTL_DAYS * 24 * HOUR);
  const org =
    orgId ??
    (
      await prisma.membership.findFirst({
        where: { userId, org: { status: 'active' } },
        orderBy: { createdAt: 'asc' },
        select: { orgId: true },
      })
    )?.orgId ??
    null;
  await prisma.session.create({
    data: {
      tokenHash: sha256(token),
      userId,
      orgId: org,
      expiresAt,
      ip: clientIp(req),
      userAgent: req.headers['user-agent']?.slice(0, 300) ?? null,
    },
  });
  reply.setCookie(SESSION_COOKIE, token, { ...cookieOptions(), expires: expiresAt });
}

export async function destroySession(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = req.cookies[SESSION_COOKIE];
  if (token) await prisma.session.deleteMany({ where: { tokenHash: sha256(token) } });
  reply.clearCookie(SESSION_COOKIE, cookieOptions());
}

/** Signs a user out everywhere (password change/reset, account disabled), optionally keeping one session. */
export async function revokeSessions(userId: string, exceptSessionId?: string): Promise<number> {
  const res = await prisma.session.deleteMany({ where: { userId, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) } });
  return res.count;
}

async function resolveMembership(userId: string, preferredOrgId: string | null) {
  const memberships = await prisma.membership.findMany({
    where: { userId },
    include: { org: true, role: true },
    orderBy: { createdAt: 'asc' },
  });
  const active = memberships.filter((m) => m.org.status === 'active');
  const chosen = active.find((m) => m.orgId === preferredOrgId) ?? active[0] ?? null;
  const suspended = !chosen ? (memberships.find((m) => m.org.status !== 'active')?.org.name ?? null) : null;
  return { chosen, suspended };
}

/** preHandler: 401 unless the request carries a valid, unexpired, non-idle session of an active user. */
export async function requireAuth(req: FastifyRequest): Promise<void> {
  const token = req.cookies[SESSION_COOKIE];
  if (!token) throw new HttpError(401, 'Not signed in');
  const session = await prisma.session.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
  const now = Date.now();
  const idleExpired = config.SESSION_IDLE_HOURS > 0 && session && now - session.lastSeenAt.getTime() > config.SESSION_IDLE_HOURS * HOUR;
  if (!session || session.expiresAt.getTime() < now || idleExpired) {
    if (session) await prisma.session.delete({ where: { id: session.id } }).catch(() => undefined);
    throw new HttpError(401, 'Your session has expired. Please sign in again.');
  }
  const u = session.user;
  if (u.status !== 'active') {
    await revokeSessions(u.id);
    throw new HttpError(401, 'This account has been disabled. Contact your administrator.');
  }

  const { chosen, suspended } = await resolveMembership(u.id, session.orgId);
  const patch: { lastSeenAt?: Date; orgId?: string | null } = {};
  if (now - session.lastSeenAt.getTime() > 60_000) patch.lastSeenAt = new Date(now);
  if ((chosen?.orgId ?? null) !== session.orgId) patch.orgId = chosen?.orgId ?? null;
  if (Object.keys(patch).length) await prisma.session.update({ where: { id: session.id }, data: patch }).catch(() => undefined);

  const user: AuthUser = { id: u.id, email: u.email, name: u.name, isPlatformAdmin: u.isPlatformAdmin, emailVerified: !!u.emailVerifiedAt };
  const isOwner = chosen?.role.key === OWNER_ROLE_KEY;
  req.user = user;
  req.auth = {
    user,
    sessionId: session.id,
    org: chosen ? { id: chosen.org.id, name: chosen.org.name, slug: chosen.org.slug } : null,
    membershipId: chosen?.id ?? null,
    role: chosen ? { id: chosen.role.id, name: chosen.role.name, isOwner } : null,
    permissions: new Set(isOwner ? ALL_PERMISSIONS : chosen ? parsePermissions(chosen.role.permissions) : []),
    suspendedOrg: suspended,
  };
}

export function authContext(req: FastifyRequest): AuthContext {
  if (!req.auth) throw new HttpError(401, 'Not signed in');
  return req.auth;
}

export function currentUser(req: FastifyRequest): AuthUser {
  return authContext(req).user;
}

/** The active company for this request; 403 if the user has none. */
export function currentOrg(req: FastifyRequest): { id: string; name: string; slug: string } {
  const ctx = authContext(req);
  if (!ctx.org) {
    throw new HttpError(
      403,
      ctx.suspendedOrg
        ? `${ctx.suspendedOrg} is suspended. Contact support to restore access.`
        : 'You are not a member of any company yet. Ask your company admin for an invite.',
    );
  }
  return ctx.org;
}

export const orgIdOf = (req: FastifyRequest) => currentOrg(req).id;

export function hasPermission(req: FastifyRequest, permission: Permission): boolean {
  return !!req.auth?.org && req.auth.permissions.has(permission);
}

/** preHandler factory: the active role must grant every listed permission. */
export function can(...permissions: Permission[]) {
  return async (req: FastifyRequest): Promise<void> => {
    currentOrg(req);
    const missing = permissions.find((p) => !req.auth!.permissions.has(p));
    if (missing) throw new HttpError(403, `Your role doesn't allow this. It needs the "${PERMISSIONS[missing].label}" permission.`);
  };
}

export async function requirePlatformAdmin(req: FastifyRequest): Promise<void> {
  if (!authContext(req).user.isPlatformAdmin) throw new HttpError(403, 'Platform admins only');
}

/** Records an action in the activity log. Never fails the request. */
export async function audit(
  req: FastifyRequest,
  action: string,
  opts: {
    orgId?: string | null;
    targetType?: string;
    targetId?: string;
    meta?: Record<string, unknown>;
    actor?: { id: string; email: string };
    /** For attempts by someone who isn't signed in (e.g. a failed sign-in): the email they typed. */
    actorEmail?: string;
  } = {},
): Promise<void> {
  const actor = opts.actor ?? req.auth?.user;
  req.audited = true;
  try {
    await prisma.auditLog.create({
      data: {
        orgId: opts.orgId === undefined ? (req.auth?.org?.id ?? null) : opts.orgId,
        actorId: actor?.id ?? null,
        actorEmail: actor?.email ?? opts.actorEmail?.slice(0, 254) ?? 'system',
        action,
        targetType: opts.targetType ?? null,
        targetId: opts.targetId ?? null,
        meta: JSON.stringify(opts.meta ?? {}),
        ip: clientIp(req),
        userAgent: req.headers['user-agent']?.slice(0, 300) ?? null,
      },
    });
  } catch (err) {
    req.log.error({ err, action }, 'failed to write audit log');
  }
}
