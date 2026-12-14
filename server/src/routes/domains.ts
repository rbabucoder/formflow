import type { Domain } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { audit, can, orgIdOf, requireAuth } from '../auth.js';
import { config } from '../config.js';
import { isUniqueViolation, prisma } from '../db.js';
import { randomToken } from '../lib/crypto.js';
import { normalizeHostname, VERIFY_METHODS, verificationInstructions } from '../lib/domains.js';
import { HttpError, notFound } from '../lib/errors.js';
import { checkAndRecord, MAX_FAILED_CHECKS } from '../lib/reverify.js';

const MAX_DOMAINS_PER_COMPANY = 20;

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

  async function findOwnedDomain(orgId: string, id: string) {
    const domain = await prisma.domain.findFirst({ where: { id, orgId } });
    if (!domain) throw notFound('Domain');
    return domain;
  }

  app.get('/', { preHandler: can('domains.view') }, async (req) => {
    const domains = await prisma.domain.findMany({ where: { orgId: orgIdOf(req) }, orderBy: { createdAt: 'asc' } });
    return { domains: domains.map(serializeDomain) };
  });

  app.post('/', { preHandler: can('domains.manage') }, async (req, reply) => {
    const orgId = orgIdOf(req);
    const body = addBody.parse(req.body);
    const hostname = normalizeHostname(body.hostname);
    if (!hostname) throw new HttpError(400, 'Enter a valid public domain, like example.com');

    const count = await prisma.domain.count({ where: { orgId } });
    if (count >= MAX_DOMAINS_PER_COMPANY) throw new HttpError(400, `You can add up to ${MAX_DOMAINS_PER_COMPANY} domains`);

    try {
      const domain = await prisma.domain.create({
        data: { orgId, hostname, verifyToken: randomToken(18), includeSubdomains: body.includeSubdomains },
      });
      await audit(req, 'domain.added', { targetType: 'domain', targetId: domain.id, meta: { hostname } });
      return reply.status(201).send({ domain: serializeDomain(domain) });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, `${hostname} is already added`);
      throw err;
    }
  });

  app.patch('/:id', { preHandler: can('domains.manage') }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = patchBody.parse(req.body);
    await findOwnedDomain(orgIdOf(req), id);
    const domain = await prisma.domain.update({ where: { id }, data: body });
    return { domain: serializeDomain(domain) };
  });

  /** Verify a pending domain, or re-check a verified one. Tries all methods unless one is given. */
  app.post('/:id/verify', { preHandler: can('domains.manage'), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { method } = verifyBody.parse(req.body ?? {});
    const existing = await findOwnedDomain(orgIdOf(req), id);
    const { domain, results } = await checkAndRecord(existing, method ? [method] : VERIFY_METHODS);
    if (!domain.verifiedAt) {
      throw new HttpError(422, 'Verification failed. None of the checks passed yet; see details below.', { checks: results });
    }
    if (!existing.verifiedAt) await audit(req, 'domain.verified', { targetType: 'domain', targetId: id, meta: { hostname: domain.hostname, method: domain.method } });
    return { domain: serializeDomain(domain), checks: results };
  });

  app.delete('/:id', { preHandler: can('domains.manage') }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const domain = await findOwnedDomain(orgIdOf(req), id);
    await prisma.domain.delete({ where: { id } });
    await audit(req, 'domain.removed', { targetType: 'domain', targetId: id, meta: { hostname: domain.hostname } });
    return reply.status(204).send();
  });
};
