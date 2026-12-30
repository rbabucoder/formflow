import type { Domain } from '@prisma/client';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit, can, orgIdOf, requireAuth, requirePlatformAdmin } from '../auth.js';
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

const companyParam = z.object({ companyId: z.string().min(1).max(64) });

async function findDomain(orgId: string, id: string) {
  const domain = await prisma.domain.findFirst({ where: { id, orgId } });
  if (!domain) throw notFound('Domain');
  return domain;
}

/** Company side: read-only, so forms can be limited to the company's verified domains. */
export const domainRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireAuth);

  app.get('/', { preHandler: can('domains.view') }, async (req) => {
    const domains = await prisma.domain.findMany({ where: { orgId: orgIdOf(req) }, orderBy: { createdAt: 'asc' } });
    return { domains: domains.map(serializeDomain) };
  });
};

/**
 * Platform admin side: adding, verifying and removing a company's domains is done by the platform admin,
 * from the company's page in the admin area. Mounted at /api/admin/companies/:companyId/domains.
 */
export const adminDomainRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireAuth);
  app.addHook('preHandler', requirePlatformAdmin);

  async function companyOf(req: FastifyRequest) {
    const { companyId } = companyParam.parse(req.params);
    const org = await prisma.organization.findUnique({ where: { id: companyId }, select: { id: true, name: true } });
    if (!org) throw notFound('Company');
    return org;
  }

  app.get('/', async (req) => {
    const org = await companyOf(req);
    const domains = await prisma.domain.findMany({ where: { orgId: org.id }, orderBy: { createdAt: 'asc' } });
    return { domains: domains.map(serializeDomain) };
  });

  app.post('/', async (req, reply) => {
    const org = await companyOf(req);
    const body = addBody.parse(req.body);
    const hostname = normalizeHostname(body.hostname);
    if (!hostname) throw new HttpError(400, 'Enter a valid public domain, like example.com');

    const count = await prisma.domain.count({ where: { orgId: org.id } });
    if (count >= MAX_DOMAINS_PER_COMPANY) throw new HttpError(400, `A company can have up to ${MAX_DOMAINS_PER_COMPANY} domains`);

    try {
      const domain = await prisma.domain.create({
        data: { orgId: org.id, hostname, verifyToken: randomToken(18), includeSubdomains: body.includeSubdomains },
      });
      await audit(req, 'domain.added', { orgId: org.id, targetType: 'domain', targetId: domain.id, meta: { hostname, company: org.name } });
      return reply.status(201).send({ domain: serializeDomain(domain) });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, `${hostname} is already added`);
      throw err;
    }
  });

  app.patch('/:id', async (req) => {
    const org = await companyOf(req);
    const { id } = idParam.parse(req.params);
    const body = patchBody.parse(req.body);
    await findDomain(org.id, id);
    const domain = await prisma.domain.update({ where: { id }, data: body });
    await audit(req, 'domain.updated', { orgId: org.id, targetType: 'domain', targetId: id, meta: { hostname: domain.hostname, company: org.name, ...body } });
    return { domain: serializeDomain(domain) };
  });

  /** Verify a pending domain, or re-check a verified one. Tries all methods unless one is given. */
  app.post('/:id/verify', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const org = await companyOf(req);
    const { id } = idParam.parse(req.params);
    const { method } = verifyBody.parse(req.body ?? {});
    const existing = await findDomain(org.id, id);
    const { domain, results } = await checkAndRecord(existing, method ? [method] : VERIFY_METHODS);
    if (!domain.verifiedAt) {
      await audit(req, 'domain.verify_failed', { orgId: org.id, targetType: 'domain', targetId: id, meta: { hostname: domain.hostname, company: org.name, method: method ?? 'all' } });
      throw new HttpError(422, 'Verification failed. None of the checks passed yet; see details below.', { checks: results });
    }
    if (!existing.verifiedAt) {
      await audit(req, 'domain.verified', { orgId: org.id, targetType: 'domain', targetId: id, meta: { hostname: domain.hostname, company: org.name, method: domain.method } });
    }
    return { domain: serializeDomain(domain), checks: results };
  });

  app.delete('/:id', async (req, reply) => {
    const org = await companyOf(req);
    const { id } = idParam.parse(req.params);
    const domain = await findDomain(org.id, id);
    await prisma.domain.delete({ where: { id } });
    await audit(req, 'domain.removed', { orgId: org.id, targetType: 'domain', targetId: id, meta: { hostname: domain.hostname, company: org.name } });
    return reply.status(204).send();
  });
};
