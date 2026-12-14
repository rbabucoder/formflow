import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from './config.js';
import { prisma } from './db.js';
import { randomToken, sha256 } from './lib/crypto.js';
import { HttpError } from './lib/errors.js';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser | null;
  }
}

export const SESSION_COOKIE = 'ff_sid';

function cookieOptions() {
  return { httpOnly: true, sameSite: 'lax' as const, secure: config.isProd, path: '/' };
}

/** Opaque random session token in an httpOnly cookie; only its SHA-256 is stored, so a DB leak can't hijack sessions. */
export async function createSession(reply: FastifyReply, userId: string): Promise<void> {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + config.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
  await prisma.session.create({ data: { tokenHash: sha256(token), userId, expiresAt } });
  reply.setCookie(SESSION_COOKIE, token, { ...cookieOptions(), expires: expiresAt });
}

export async function destroySession(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = req.cookies[SESSION_COOKIE];
  if (token) await prisma.session.deleteMany({ where: { tokenHash: sha256(token) } });
  reply.clearCookie(SESSION_COOKIE, cookieOptions());
}

/** preHandler: rejects with 401 unless a valid session cookie is present. */
export async function requireAuth(req: FastifyRequest): Promise<void> {
  const token = req.cookies[SESSION_COOKIE];
  if (!token) throw new HttpError(401, 'Not signed in');
  const session = await prisma.session.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
  if (!session || session.expiresAt < new Date()) {
    if (session) await prisma.session.delete({ where: { id: session.id } }).catch(() => undefined);
    throw new HttpError(401, 'Session expired, please sign in again');
  }
  req.user = { id: session.user.id, email: session.user.email, name: session.user.name };
}

export function currentUser(req: FastifyRequest): AuthUser {
  if (!req.user) throw new HttpError(401, 'Not signed in');
  return req.user;
}
