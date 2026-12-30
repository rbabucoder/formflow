import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  audit,
  authContext,
  createSession,
  destroySession,
  requireAuth,
  revokeSessions,
  SESSION_COOKIE,
  type AuthContext,
} from '../auth.js';
import { config } from '../config.js';
import { isUniqueViolation, prisma } from '../db.js';
import {
  consumeAuthToken,
  issueAuthToken,
  sendAccountLockedEmail,
  sendPasswordChangedEmail,
  sendPasswordResetEmail,
  sendVerifyEmail,
} from '../lib/accountEmails.js';
import { runInBackground } from '../lib/background.js';
import { hashPassword, sha256, verifyPassword } from '../lib/crypto.js';
import { HttpError } from '../lib/errors.js';
import { PASSWORD_MIN, passwordProblem } from '../lib/password.js';
import { PERMISSIONS } from '../lib/permissions.js';
import { createOrganization } from '../lib/tenancy.js';

const email = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email').max(254));
const personName = z.string().trim().min(1, 'Name is required').max(80);
const password = z.string().min(1, 'Password is required').max(200, 'Password is too long');

const loginBody = z.object({ email, password });
const registerBody = z.object({
  name: personName,
  email,
  password,
  // Optional for API clients; the sign-up page always asks for it.
  company: z.string().trim().min(2, 'Company name is required').max(80).optional(),
});
const tokenParam = z.object({ token: z.string().min(20).max(100) });

function assertStrongPassword(pw: string, ctx: { email?: string; name?: string }) {
  const problem = passwordProblem(pw, ctx);
  if (problem) throw new HttpError(400, problem, { field: 'password' });
}

// Used when the email doesn't exist, so login takes the same time either way (no user enumeration by timing).
let dummyHash: Promise<string> | undefined;

/** Everything the dashboard needs to know about the signed-in user. */
export async function mePayload(ctx: AuthContext) {
  const memberships = await prisma.membership.findMany({
    where: { userId: ctx.user.id },
    include: { org: { select: { id: true, name: true, slug: true, status: true } }, role: { select: { name: true } } },
    orderBy: { createdAt: 'asc' },
  });
  return {
    user: ctx.user,
    org: ctx.org,
    role: ctx.role,
    permissions: [...ctx.permissions],
    suspendedOrg: ctx.suspendedOrg,
    companies: memberships.map((m) => ({ id: m.org.id, name: m.org.name, slug: m.org.slug, role: m.role.name, suspended: m.org.status !== 'active' })),
  };
}

/** Like requireAuth, but a missing/expired session isn't an error. */
async function optionalAuth(req: FastifyRequest): Promise<AuthContext | null> {
  if (!req.cookies[SESSION_COOKIE]) return null;
  try {
    await requireAuth(req);
    return req.auth;
  } catch {
    return null;
  }
}

async function findValidInvite(token: string) {
  const invite = await prisma.invite.findUnique({
    where: { tokenHash: sha256(token) },
    include: { org: { select: { id: true, name: true, status: true } }, role: { select: { id: true, name: true } } },
  });
  if (!invite || invite.expiresAt < new Date()) throw new HttpError(404, 'This invitation is invalid or has expired. Ask your admin to send a new one.');
  if (invite.org.status !== 'active') throw new HttpError(403, `${invite.org.name} is suspended. Contact support.`);
  return invite;
}

export const authRoutes: FastifyPluginAsync = async (app) => {
  const strictLimit = { rateLimit: { max: 10, timeWindow: '1 minute' } };
  const emailLimit = { rateLimit: { max: 5, timeWindow: '15 minutes' } };

  app.get('/config', async () => ({ signupEnabled: config.allowSignup, passwordMin: PASSWORD_MIN, permissions: PERMISSIONS }));

  app.post('/register', { config: strictLimit }, async (req, reply) => {
    if (!config.allowSignup) throw new HttpError(403, 'Sign-up is closed. Ask your company admin to invite you.');
    const body = registerBody.parse(req.body);
    assertStrongPassword(body.password, body);
    const passwordHash = await hashPassword(body.password);
    let created: { userId: string; orgId: string };
    try {
      created = await prisma.$transaction(async (tx) => {
        const user = await tx.user.create({ data: { email: body.email, name: body.name, passwordHash } });
        const { org } = await createOrganization(tx, { name: body.company ?? `${body.name}'s company`, ownerId: user.id });
        return { userId: user.id, orgId: org.id };
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'An account with this email already exists. Sign in instead.');
      throw err;
    }
    await createSession(req, reply, created.userId, created.orgId);
    await audit(req, 'company.created', { orgId: created.orgId, actor: { id: created.userId, email: body.email }, meta: { name: body.company ?? null } });
    const token = await issueAuthToken(created.userId, 'email_verify');
    runInBackground(() => sendVerifyEmail(body.email, token), (err) => req.log.error(err));
    // The dashboard loads /me next; the new session cookie is on this response.
    return reply.status(201).send({ ok: true });
  });

  app.post('/login', { config: strictLimit }, async (req, reply) => {
    const body = loginBody.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: body.email } });
    if (!user) {
      dummyHash ??= hashPassword('timing-equalizer-password');
      await verifyPassword(body.password, await dummyHash);
      await audit(req, 'auth.login_failed', { orgId: null, actorEmail: body.email, meta: { reason: 'unknown email' } });
      throw new HttpError(401, 'Invalid email or password');
    }
    const lockedFor = user.lockedUntil ? user.lockedUntil.getTime() - Date.now() : 0;
    if (lockedFor > 0) {
      const mins = Math.ceil(lockedFor / 60_000);
      await audit(req, 'auth.login_blocked', { orgId: null, actor: { id: user.id, email: user.email }, meta: { reason: 'account locked' } });
      throw new HttpError(429, `Too many failed attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}, or reset your password.`);
    }
    if (!(await verifyPassword(body.password, user.passwordHash))) {
      const updated = await prisma.user.update({ where: { id: user.id }, data: { failedLogins: { increment: 1 } }, select: { failedLogins: true } });
      if (updated.failedLogins >= config.LOGIN_MAX_ATTEMPTS) {
        await prisma.user.update({
          where: { id: user.id },
          data: { failedLogins: 0, lockedUntil: new Date(Date.now() + config.LOGIN_LOCK_MINUTES * 60_000) },
        });
        await audit(req, 'auth.locked', { orgId: null, actor: { id: user.id, email: user.email } });
        runInBackground(() => sendAccountLockedEmail(user.email, config.LOGIN_LOCK_MINUTES), (err) => req.log.error(err));
        throw new HttpError(429, `Too many failed attempts. Your account is locked for ${config.LOGIN_LOCK_MINUTES} minutes.`);
      }
      await audit(req, 'auth.login_failed', { orgId: null, actor: { id: user.id, email: user.email }, meta: { reason: 'wrong password', attempt: updated.failedLogins } });
      throw new HttpError(401, 'Invalid email or password');
    }
    // Checked only after the password, so a wrong password never reveals that an account is disabled.
    if (user.status !== 'active') {
      await audit(req, 'auth.login_blocked', { orgId: null, actor: { id: user.id, email: user.email }, meta: { reason: 'account disabled' } });
      throw new HttpError(403, 'This account has been disabled. Contact your administrator.');
    }

    await prisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() } });
    await destroySession(req, reply); // drop any session this browser already had
    await createSession(req, reply, user.id);
    await audit(req, 'auth.login', { orgId: null, actor: { id: user.id, email: user.email } });
    return { ok: true };
  });

  app.post('/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    const session = token ? await prisma.session.findUnique({ where: { tokenHash: sha256(token) }, include: { user: { select: { id: true, email: true } } } }) : null;
    if (session) await audit(req, 'auth.logout', { orgId: null, actor: session.user });
    await destroySession(req, reply);
    return reply.status(204).send();
  });

  app.get('/me', { preHandler: requireAuth }, async (req) => mePayload(authContext(req)));

  app.post('/switch-company', { preHandler: requireAuth }, async (req) => {
    const { orgId } = z.object({ orgId: z.string().min(1).max(50) }).parse(req.body);
    const ctx = authContext(req);
    const m = await prisma.membership.findUnique({ where: { orgId_userId: { orgId, userId: ctx.user.id } }, include: { org: true } });
    if (!m) throw new HttpError(404, 'Company not found');
    if (m.org.status !== 'active') throw new HttpError(403, `${m.org.name} is suspended`);
    await prisma.session.update({ where: { id: ctx.sessionId }, data: { orgId } });
    await audit(req, 'auth.company_switched', { orgId, meta: { from: ctx.org?.name ?? null, to: m.org.name } });
    await requireAuth(req);
    return mePayload(authContext(req));
  });

  // ---- Password reset & email verification ----

  app.post('/forgot-password', { config: emailLimit }, async (req) => {
    const body = z.object({ email }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: body.email } });
    await audit(req, 'auth.reset_requested', { orgId: null, actor: user ? { id: user.id, email: user.email } : undefined, actorEmail: body.email, meta: user ? {} : { reason: 'unknown email' } });
    if (user && user.status === 'active') {
      // Token creation and sending happen off the request, so the response time doesn't reveal whether the account exists.
      runInBackground(async () => sendPasswordResetEmail(user.email, await issueAuthToken(user.id, 'password_reset')), (err) => req.log.error(err));
    }
    return { ok: true, message: 'If an account exists for that email, we have sent a reset link.' };
  });

  app.post('/reset-password', { config: strictLimit }, async (req) => {
    const body = z.object({ token: z.string().min(20).max(100), password }).parse(req.body);
    const row = await prisma.authToken.findUnique({ where: { tokenHash: sha256(body.token) }, include: { user: true } });
    if (!row || row.type !== 'password_reset' || row.usedAt || row.expiresAt < new Date()) {
      throw new HttpError(400, 'This reset link is invalid or has expired. Request a new one.');
    }
    assertStrongPassword(body.password, { email: row.user.email, name: row.user.name });
    const userId = await consumeAuthToken(body.token, 'password_reset');
    if (!userId) throw new HttpError(400, 'This reset link has already been used. Request a new one.');
    await prisma.user.update({
      where: { id: userId },
      // Following the emailed link proves the address, and unlocks a locked account.
      data: { passwordHash: await hashPassword(body.password), passwordChangedAt: new Date(), failedLogins: 0, lockedUntil: null, emailVerifiedAt: row.user.emailVerifiedAt ?? new Date() },
    });
    await revokeSessions(userId);
    await audit(req, 'auth.password_reset', { orgId: null, actor: { id: userId, email: row.user.email } });
    runInBackground(() => sendPasswordChangedEmail(row.user.email), (err) => req.log.error(err));
    return { ok: true };
  });

  app.post('/verify-email', { config: strictLimit }, async (req) => {
    const { token } = tokenParam.parse(req.body);
    const userId = await consumeAuthToken(token, 'email_verify');
    if (!userId) throw new HttpError(400, 'This confirmation link is invalid or has expired.');
    const verified = await prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() }, select: { id: true, email: true } });
    await audit(req, 'auth.email_verified', { orgId: null, actor: verified });
    return { ok: true };
  });

  app.post('/resend-verification', { preHandler: requireAuth, config: emailLimit }, async (req) => {
    const { user } = authContext(req);
    if (user.emailVerified) return { ok: true, alreadyVerified: true };
    const token = await issueAuthToken(user.id, 'email_verify');
    runInBackground(() => sendVerifyEmail(user.email, token), (err) => req.log.error(err));
    await audit(req, 'auth.verification_resent', { orgId: null });
    return { ok: true };
  });

  // ---- Own account ----

  app.patch('/profile', { preHandler: requireAuth }, async (req) => {
    const body = z.object({ name: personName }).parse(req.body);
    const { user } = authContext(req);
    await prisma.user.update({ where: { id: user.id }, data: { name: body.name } });
    if (body.name !== user.name) await audit(req, 'auth.profile_updated', { orgId: null, meta: { from: user.name, to: body.name } });
    await requireAuth(req);
    return mePayload(authContext(req));
  });

  app.post('/change-password', { preHandler: requireAuth, config: strictLimit }, async (req) => {
    const body = z.object({ currentPassword: password, newPassword: password }).parse(req.body);
    const ctx = authContext(req);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } });
    if (!(await verifyPassword(body.currentPassword, user.passwordHash))) throw new HttpError(400, 'Current password is incorrect', { field: 'currentPassword' });
    if (body.currentPassword === body.newPassword) throw new HttpError(400, 'New password must be different from the current one', { field: 'password' });
    assertStrongPassword(body.newPassword, user);
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(body.newPassword), passwordChangedAt: new Date() } });
    const signedOut = await revokeSessions(user.id, ctx.sessionId);
    await audit(req, 'auth.password_changed', { orgId: null });
    runInBackground(() => sendPasswordChangedEmail(user.email), (err) => req.log.error(err));
    return { ok: true, signedOut };
  });

  app.get('/sessions', { preHandler: requireAuth }, async (req) => {
    const ctx = authContext(req);
    const sessions = await prisma.session.findMany({ where: { userId: ctx.user.id, expiresAt: { gt: new Date() } }, orderBy: { lastSeenAt: 'desc' } });
    return {
      items: sessions.map((s) => ({ id: s.id, ip: s.ip, userAgent: s.userAgent, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt, current: s.id === ctx.sessionId })),
    };
  });

  app.delete('/sessions/:id', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = z.object({ id: z.string().min(1).max(50) }).parse(req.params);
    const ctx = authContext(req);
    if (id === ctx.sessionId) throw new HttpError(400, 'Use "Sign out" to end the current session');
    const res = await prisma.session.deleteMany({ where: { id, userId: ctx.user.id } });
    if (!res.count) throw new HttpError(404, 'Session not found');
    await audit(req, 'auth.session_revoked', { orgId: null, targetType: 'session', targetId: id });
    return reply.status(204).send();
  });

  app.post('/sessions/revoke-others', { preHandler: requireAuth }, async (req) => {
    const ctx = authContext(req);
    const signedOut = await revokeSessions(ctx.user.id, ctx.sessionId);
    await audit(req, 'auth.sessions_revoked', { orgId: null, meta: { count: signedOut } });
    return { signedOut };
  });

  // ---- Invitations ----

  app.get('/invites/:token', async (req) => {
    const { token } = tokenParam.parse(req.params);
    const invite = await findValidInvite(token);
    const [inviter, existing, ctx] = await Promise.all([
      invite.invitedById ? prisma.user.findUnique({ where: { id: invite.invitedById }, select: { name: true } }) : null,
      prisma.user.findUnique({ where: { email: invite.email }, select: { id: true } }),
      optionalAuth(req),
    ]);
    return {
      email: invite.email,
      company: invite.org.name,
      role: invite.role.name,
      invitedBy: inviter?.name ?? null,
      expiresAt: invite.expiresAt,
      accountExists: !!existing,
      signedInAs: ctx?.user.email ?? null,
    };
  });

  app.post('/invites/:token/accept', { config: strictLimit }, async (req, reply) => {
    const { token } = tokenParam.parse(req.params);
    const invite = await findValidInvite(token);
    const existing = await prisma.user.findUnique({ where: { email: invite.email } });
    const ctx = await optionalAuth(req);
    let userId: string;

    if (existing) {
      // An existing account joins only from its own session: the invite link alone must never sign anyone in.
      if (!ctx || ctx.user.id !== existing.id) {
        throw new HttpError(401, `Sign in as ${invite.email} to accept this invitation.`, { code: 'SIGN_IN_REQUIRED' });
      }
      if (existing.status !== 'active') throw new HttpError(403, 'This account has been disabled.');
      userId = existing.id;
    } else {
      const body = z.object({ name: personName, password }).parse(req.body);
      assertStrongPassword(body.password, { email: invite.email, name: body.name });
      const passwordHash = await hashPassword(body.password);
      try {
        // Opening the emailed link proves the address.
        userId = (await prisma.user.create({ data: { email: invite.email, name: body.name, passwordHash, emailVerifiedAt: new Date() } })).id;
      } catch (err) {
        if (isUniqueViolation(err)) throw new HttpError(409, 'An account with this email was just created. Sign in and open the link again.');
        throw err;
      }
    }

    await prisma.$transaction(async (tx) => {
      const claimed = await tx.invite.deleteMany({ where: { id: invite.id } });
      if (!claimed.count) throw new HttpError(404, 'This invitation has already been used.');
      await tx.membership.upsert({
        where: { orgId_userId: { orgId: invite.orgId, userId } },
        create: { orgId: invite.orgId, userId, roleId: invite.roleId },
        update: {},
      });
    });

    if (ctx && ctx.user.id === userId) {
      await prisma.session.update({ where: { id: ctx.sessionId }, data: { orgId: invite.orgId } });
    } else {
      await destroySession(req, reply);
      await createSession(req, reply, userId, invite.orgId);
    }
    await audit(req, 'member.joined', { orgId: invite.orgId, actor: { id: userId, email: invite.email }, targetType: 'user', targetId: userId, meta: { role: invite.role.name } });
    return { ok: true, company: invite.org.name };
  });
};
