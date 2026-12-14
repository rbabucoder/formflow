import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config.js';
import { prisma } from '../db.js';

/** Deletes expired sessions, used/expired one-time tokens, long-expired invites and old activity log entries. */
export async function cleanupAuthData(now = new Date()) {
  const idleCutoff = config.SESSION_IDLE_HOURS > 0 ? new Date(now.getTime() - config.SESSION_IDLE_HOURS * 3_600_000) : null;
  const [sessions, tokens, invites, audit] = await Promise.all([
    prisma.session.deleteMany({ where: { OR: [{ expiresAt: { lt: now } }, ...(idleCutoff ? [{ lastSeenAt: { lt: idleCutoff } }] : [])] } }),
    prisma.authToken.deleteMany({ where: { OR: [{ expiresAt: { lt: now } }, { usedAt: { not: null } }] } }),
    // Expired invites stay visible for 30 days so admins can resend them, then go.
    prisma.invite.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - 30 * 86_400_000) } } }),
    prisma.auditLog.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - config.AUDIT_LOG_DAYS * 86_400_000) } } }),
  ]);
  return { sessions: sessions.count, tokens: tokens.count, invites: invites.count, audit: audit.count };
}

export function startCleanupJob(log: FastifyBaseLogger): () => void {
  const run = () =>
    cleanupAuthData()
      .then((r) => {
        if (r.sessions + r.tokens + r.invites + r.audit) log.info(r, 'Cleaned up expired auth data');
      })
      .catch((err) => log.error(err));
  const timer = setInterval(run, 3_600_000);
  timer.unref();
  run();
  return () => clearInterval(timer);
}
