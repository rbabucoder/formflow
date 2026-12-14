import type { Domain } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { currentUser, requireAuth } from '../auth.js';
import { config } from '../config.js';
import { isUniqueViolation, prisma } from '../db.js';
import { randomToken } from '../lib/crypto.js';
import { normalizeHostname, VERIFY_METHODS, verificationInstructions } from '../lib/domains.js';
import { HttpError, notFound } from '../lib/errors.js';
import { checkAndRecord, MAX_FAILED_CHECKS } from '../lib/reverify.js';

const MAX_DOMAINS_PER_USER = 20;

const addBody = z
  .object({ hostname: z.string().min(1, 'Enter a domain').max(300), includeSubdomains: z.boolean().default(true) })
  .strict();
const patchBody = z.object({ includeSubdomains: z.boolean() }).strict();
const verifyBody = z.object({ method: z.enum(VERIFY_METHODS).optional() }).strict();
const idParam = z.object({ id: z.string().min(1).max(64) });

export function domainStatus(d: Domain): 'verified' | 'at_risk' | 'revoked' | 'pending' {
  if (d.verifiedAt) return d.failedChecks > 0 ? 'at_risk' : 'verified';
  return d.failedChecks >= MAX_FAILED_CHECKS ? 'revoked' : 'pending';
}

function serializeDomain(d: Domain) {
  return {
    id: d.id,
    hostname: d.hostname,
    status: domainStatus(d),
    verified: d.verifiedAt !== null,
    verifiedAt: d.verifiedAt,
    method: d.method,
    includeSubdomains: d.includeSubdomains,
    lastCheckedAt: d.lastCheckedAt,
    failedChecks: d.failedChecks,
    maxFailedChecks: MAX_FAILED_CHECKS,
    lastError: d.lastError,
    instructions: verificationInstructions(d.hostname, d.verifyToken),
    reverifyEveryMinutes: config.REVERIFY_INTERVAL_MINUTES,
    createdAt: d.createdAt,
  };
}

export const domainRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireAuth);

  async function findOwnedDomain(userId: string, id: string) {
    const domain = await prisma.domain.findFirst({ where: { id, userId } });
    if (!domain) throw notFound('Domain');
    return domain;
  }

  app.get('/', async (req) => {
    const domains = await prisma.domain.findMany({ where: { userId: currentUser(req).id }, orderBy: { createdAt: 'asc' } });
    return { domains: domains.map(serializeDomain) };
  });

  app.post('/', async (req, reply) => {
    const user = currentUser(req);
    const body = addBody.parse(req.body);
    const hostname = normalizeHostname(body.hostname);
    if (!hostname) throw new HttpError(400, 'Enter a valid public domain, like example.com');

    const count = await prisma.domain.count({ where: { userId: user.id } });
    if (count >= MAX_DOMAINS_PER_USER) throw new HttpError(400, `You can add up to ${MAX_DOMAINS_PER_USER} domains`);

    try {
      const domain = await prisma.domain.create({
        data: { userId: user.id, hostname, verifyToken: randomToken(18), includeSubdomains: body.includeSubdomains },
      });
      return reply.status(201).send({ domain: serializeDomain(domain) });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, `${hostname} is already added`);
      throw err;
    }
  });

  app.patch('/:id', async (req) => {
    const { id } = idParam.parse(req.params);
    const body = patchBody.parse(req.body);
    await findOwnedDomain(currentUser(req).id, id);
    const domain = await prisma.domain.update({ where: { id }, data: body });
    return { domain: serializeDomain(domain) };
  });

  /** Verify a pending domain, or re-check a verified one. Tries all methods unless one is given. */
  app.post('/:id/verify', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { method } = verifyBody.parse(req.body ?? {});
    const existing = await findOwnedDomain(currentUser(req).id, id);
    const { domain, results } = await checkAndRecord(existing, method ? [method] : VERIFY_METHODS);
    if (!domain.verifiedAt) {
      throw new HttpError(422, 'Verification failed. None of the checks passed yet; see details below.', { checks: results });
    }
    return { domain: serializeDomain(domain), checks: results };
  });

  app.delete('/:id', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    await findOwnedDomain(currentUser(req).id, id);
    await prisma.domain.delete({ where: { id } });
    return reply.status(204).send();
  });
};
