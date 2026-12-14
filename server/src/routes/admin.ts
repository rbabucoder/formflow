import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { audit, authContext, requireAuth, requirePlatformAdmin, revokeSessions } from '../auth.js';
import { prisma } from '../db.js';
import { issueAuthToken, sendPasswordResetEmail } from '../lib/accountEmails.js';
import { HttpError, notFound } from '../lib/errors.js';
import { issueInvite } from '../lib/invites.js';
import { OWNER_ROLE_KEY } from '../lib/permissions.js';
import { createOrganization } from '../lib/tenancy.js';

const idParam = z.object({ id: z.string().min(1).max(50) });
const email = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email').max(254));
const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['active', 'suspended', 'disabled']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(10).max(100).default(25),
});

/**
 * Platform operator API. Admins manage companies and accounts but deliberately get no route
 * into a company's forms or leads: tenant data stays with the tenant.
 */
export const adminRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireAuth);
  app.addHook('preHandler', requirePlatformAdmin);

  app.get('/stats', async () => {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const [companies, suspended, users, forms, responses30d] = await Promise.all([
      prisma.organization.count(),
      prisma.organization.count({ where: { status: 'suspended' } }),
      prisma.user.count(),
      prisma.form.count(),
      prisma.submission.count({ where: { createdAt: { gte: since } } }),
    ]);
    return { companies, suspended, users, forms, responses30d };
  });

  // ---- Companies ----

  app.get('/companies', async (req) => {
    const q = listQuery.parse(req.query);
    const where = {
      ...(q.q ? { OR: [{ name: { contains: q.q } }, { slug: { contains: q.q.toLowerCase() } }, { members: { some: { user: { email: { contains: q.q.toLowerCase() } } } } }] } : {}),
      ...(q.status === 'active' || q.status === 'suspended' ? { status: q.status } : {}),
    };
    const [total, rows] = await Promise.all([
      prisma.organization.count({ where }),
      prisma.organization.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: {
          _count: { select: { members: true, forms: true, invites: true } },
          members: { where: { role: { key: OWNER_ROLE_KEY } }, select: { user: { select: { email: true } } } },
        },
      }),
    ]);
    const counts = await prisma.submission.groupBy({
      by: ['formId'],
      where: { form: { orgId: { in: rows.map((r) => r.id) } } },
      _count: { _all: true },
    });
    const formOrg = new Map(
      (await prisma.form.findMany({ where: { orgId: { in: rows.map((r) => r.id) } }, select: { id: true, orgId: true } })).map((f) => [f.id, f.orgId]),
    );
    const responses = new Map<string, number>();
    for (const c of counts) {
      const org = formOrg.get(c.formId);
      if (org) responses.set(org, (responses.get(org) ?? 0) + c._count._all);
    }
    return {
      total,
      page: q.page,
      pageSize: q.pageSize,
      items: rows.map((o) => ({
        id: o.id,
        name: o.name,
        slug: o.slug,
        status: o.status,
        createdAt: o.createdAt,
        owners: o.members.map((m) => m.user.email),
        memberCount: o._count.members,
        pendingInvites: o._count.invites,
        formCount: o._count.forms,
        responseCount: responses.get(o.id) ?? 0,
      })),
    };
  });

  app.post('/companies', async (req, reply) => {
    const body = z.object({ name: z.string().trim().min(2, 'Company name is required').max(80), ownerEmail: email }).parse(req.body);
    const { org, ownerRoleId } = await prisma.$transaction((tx) => createOrganization(tx, { name: body.name }));
    const { user } = authContext(req);
    const invite = await issueInvite({ orgId: org.id, orgName: org.name, email: body.ownerEmail, roleId: ownerRoleId, inviter: user, log: (e) => req.log.error(e) });
    await audit(req, 'admin.company_created', { orgId: null, targetType: 'company', targetId: org.id, meta: { name: org.name, ownerEmail: body.ownerEmail } });
    return reply.status(201).send({ id: org.id, name: org.name, slug: org.slug, invite });
  });

  app.get('/companies/:id', async (req) => {
    const { id } = idParam.parse(req.params);
    const org = await prisma.organization.findUnique({
      where: { id },
      include: {
        members: { include: { user: { select: { id: true, name: true, email: true, status: true, lastLoginAt: true } }, role: { select: { name: true, key: true } } }, orderBy: { createdAt: 'asc' } },
        invites: { include: { role: { select: { id: true, name: true } } }, orderBy: { createdAt: 'desc' } },
        _count: { select: { forms: true, domains: true, roles: true } },
      },
    });
    if (!org) throw notFound('Company');
    return {
      id: org.id,
      name: org.name,
      slug: org.slug,
      status: org.status,
      createdAt: org.createdAt,
      formCount: org._count.forms,
      domainCount: org._count.domains,
      roleCount: org._count.roles,
      members: org.members.map((m) => ({
        id: m.id,
        user: { id: m.user.id, name: m.user.name, email: m.user.email, disabled: m.user.status !== 'active', lastLoginAt: m.user.lastLoginAt },
        role: m.role.name,
        isOwner: m.role.key === OWNER_ROLE_KEY,
        joinedAt: m.createdAt,
      })),
      invites: org.invites.map((i) => ({ id: i.id, email: i.email, role: i.role.name, expiresAt: i.expiresAt, expired: i.expiresAt < new Date() })),
    };
  });

  app.patch('/companies/:id', async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ name: z.string().trim().min(2).max(80).optional(), status: z.enum(['active', 'suspended']).optional() }).parse(req.body);
    const org = await prisma.organization.findUnique({ where: { id } });
    if (!org) throw notFound('Company');
    const updated = await prisma.organization.update({ where: { id }, data: body });
    if (body.status && body.status !== org.status) {
      await audit(req, body.status === 'suspended' ? 'admin.company_suspended' : 'admin.company_restored', { orgId: null, targetType: 'company', targetId: id, meta: { name: org.name } });
    }
    if (body.name && body.name !== org.name) {
      await audit(req, 'admin.company_renamed', { orgId: null, targetType: 'company', targetId: id, meta: { from: org.name, to: body.name } });
    }
    return { id: updated.id, name: updated.name, slug: updated.slug, status: updated.status };
  });

  /** Permanently deletes the company and everything in it. The exact name must be typed back. */
  app.delete('/companies/:id', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { confirm } = z.object({ confirm: z.string() }).parse(req.body ?? {});
    const org = await prisma.organization.findUnique({ where: { id } });
    if (!org) throw notFound('Company');
    if (confirm.trim() !== org.name) throw new HttpError(400, 'Type the company name exactly to confirm deletion');
    // Memberships reference roles without cascade, so remove them first; the rest cascades from the organization.
    await prisma.$transaction([prisma.membership.deleteMany({ where: { orgId: id } }), prisma.organization.delete({ where: { id } })]);
    await prisma.session.updateMany({ where: { orgId: id }, data: { orgId: null } });
    await audit(req, 'admin.company_deleted', { orgId: null, targetType: 'company', targetId: id, meta: { name: org.name } });
    return reply.status(204).send();
  });

  app.post('/companies/:id/invite-owner', async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ email }).parse(req.body);
    const org = await prisma.organization.findUnique({ where: { id } });
    if (!org) throw notFound('Company');
    const already = await prisma.membership.findFirst({ where: { orgId: id, user: { email: body.email } }, select: { id: true } });
    if (already) throw new HttpError(409, `${body.email} is already a member of ${org.name}`);
    const role = await prisma.role.findUniqueOrThrow({ where: { orgId_key: { orgId: id, key: OWNER_ROLE_KEY } } });
    const invite = await issueInvite({ orgId: id, orgName: org.name, email: body.email, roleId: role.id, inviter: authContext(req).user, log: (e) => req.log.error(e) });
    await audit(req, 'admin.owner_invited', { orgId: null, targetType: 'company', targetId: id, meta: { email: body.email } });
    return invite;
  });

  // ---- Users ----

  app.get('/users', async (req) => {
    const q = listQuery.parse(req.query);
    const where = {
      ...(q.q ? { OR: [{ email: { contains: q.q.toLowerCase() } }, { name: { contains: q.q } }] } : {}),
      ...(q.status === 'active' || q.status === 'disabled' ? { status: q.status } : {}),
    };
    const [total, rows] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: { memberships: { include: { org: { select: { id: true, name: true } }, role: { select: { name: true } } } } },
      }),
    ]);
    const now = new Date();
    return {
      total,
      page: q.page,
      pageSize: q.pageSize,
      items: rows.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        status: u.status,
        isPlatformAdmin: u.isPlatformAdmin,
        emailVerified: !!u.emailVerifiedAt,
        locked: !!u.lockedUntil && u.lockedUntil > now,
        lastLoginAt: u.lastLoginAt,
        createdAt: u.createdAt,
        companies: u.memberships.map((m) => ({ id: m.org.id, name: m.org.name, role: m.role.name })),
      })),
    };
  });

  app.patch('/users/:id', async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ status: z.enum(['active', 'disabled']).optional(), isPlatformAdmin: z.boolean().optional() }).parse(req.body);
    if (id === authContext(req).user.id) throw new HttpError(403, "You can't change your own account here");
    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) throw notFound('User');
    await prisma.user.update({ where: { id }, data: body });
    if (body.status === 'disabled') await revokeSessions(id);
    if (body.status && body.status !== user.status) {
      await audit(req, body.status === 'disabled' ? 'admin.user_disabled' : 'admin.user_enabled', { orgId: null, targetType: 'user', targetId: id, meta: { email: user.email } });
    }
    if (body.isPlatformAdmin !== undefined && body.isPlatformAdmin !== user.isPlatformAdmin) {
      await audit(req, body.isPlatformAdmin ? 'admin.admin_granted' : 'admin.admin_revoked', { orgId: null, targetType: 'user', targetId: id, meta: { email: user.email } });
    }
    return { ok: true };
  });

  app.post('/users/:id/unlock', async (req) => {
    const { id } = idParam.parse(req.params);
    const user = await prisma.user.update({ where: { id }, data: { failedLogins: 0, lockedUntil: null } }).catch(() => null);
    if (!user) throw notFound('User');
    await audit(req, 'admin.user_unlocked', { orgId: null, targetType: 'user', targetId: id, meta: { email: user.email } });
    return { ok: true };
  });

  app.post('/users/:id/send-reset', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) throw notFound('User');
    await sendPasswordResetEmail(user.email, await issueAuthToken(user.id, 'password_reset'));
    await audit(req, 'admin.reset_sent', { orgId: null, targetType: 'user', targetId: id, meta: { email: user.email } });
    return { ok: true };
  });

  app.get('/audit', async (req) => {
    const q = z
      .object({
        page: z.coerce.number().int().min(1).max(10_000).default(1),
        pageSize: z.coerce.number().int().min(10).max(100).default(50),
        scope: z.enum(['platform', 'all']).default('platform'),
      })
      .parse(req.query);
    const where = q.scope === 'platform' ? { orgId: null } : {};
    const [total, rows] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    ]);
    return {
      total,
      page: q.page,
      pageSize: q.pageSize,
      items: rows.map((r) => ({ id: r.id, orgId: r.orgId, action: r.action, actorEmail: r.actorEmail, targetType: r.targetType, targetId: r.targetId, meta: JSON.parse(r.meta) as unknown, ip: r.ip, createdAt: r.createdAt })),
    };
  });
};
