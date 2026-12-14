import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit, authContext, can, currentOrg, requireAuth } from '../auth.js';
import { isUniqueViolation, prisma } from '../db.js';
import { HttpError, notFound } from '../lib/errors.js';
import { issueInvite, serializeInvite } from '../lib/invites.js';
import { ALL_PERMISSIONS, OWNER_ROLE_KEY, PERMISSIONS, normalizePermissions, parsePermissions, type Permission } from '../lib/permissions.js';
import { countOwners } from '../lib/tenancy.js';

const idParam = z.object({ id: z.string().min(1).max(50) });
const email = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email').max(254));

const roleBody = z.object({
  name: z.string().trim().min(2, 'Role name must be at least 2 characters').max(40),
  description: z.string().trim().max(200).default(''),
  permissions: z.array(z.string().max(50)).max(ALL_PERMISSIONS.length * 2),
});

type RoleRow = { id: string; key: string | null; name: string; permissions: string };
const roleGrants = (r: RoleRow): Permission[] => (r.key === OWNER_ROLE_KEY ? ALL_PERMISSIONS : parsePermissions(r.permissions));

/**
 * Privilege-escalation guard: you can only hand out (or manage someone holding) permissions you have yourself,
 * and only owners can touch the owner role.
 */
function assertCanGrant(req: FastifyRequest, role: RoleRow, verb: string) {
  const ctx = authContext(req);
  if (ctx.role?.isOwner) return;
  if (role.key === OWNER_ROLE_KEY) throw new HttpError(403, `Only an owner can ${verb} the Owner role`);
  const missing = roleGrants(role).filter((p) => !ctx.permissions.has(p));
  if (missing.length) {
    throw new HttpError(403, `You can't ${verb} "${role.name}": it has permissions you don't have (${missing.map((p) => PERMISSIONS[p].label).join(', ')})`);
  }
}

function serializeRole(r: RoleRow & { description: string; createdAt: Date; _count?: { members: number; invites: number } }) {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    isOwner: r.key === OWNER_ROLE_KEY,
    permissions: roleGrants(r),
    memberCount: r._count?.members ?? 0,
    inviteCount: r._count?.invites ?? 0,
    createdAt: r.createdAt,
  };
}

async function findRole(orgId: string, id: string) {
  const role = await prisma.role.findFirst({ where: { id, orgId } });
  if (!role) throw notFound('Role');
  return role;
}

async function findMember(orgId: string, id: string) {
  const m = await prisma.membership.findFirst({ where: { id, orgId }, include: { role: true, user: { select: { id: true, email: true, name: true } } } });
  if (!m) throw notFound('Member');
  return m;
}

export const companyRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireAuth);

  // ---- Company ----

  app.get('/', async (req) => {
    const org = currentOrg(req);
    const [members, forms, row] = await Promise.all([
      prisma.membership.count({ where: { orgId: org.id } }),
      prisma.form.count({ where: { orgId: org.id } }),
      prisma.organization.findUniqueOrThrow({ where: { id: org.id }, select: { createdAt: true } }),
    ]);
    return { ...org, createdAt: row.createdAt, memberCount: members, formCount: forms };
  });

  app.patch('/', { preHandler: can('company.manage') }, async (req) => {
    const org = currentOrg(req);
    const body = z.object({ name: z.string().trim().min(2, 'Company name is required').max(80) }).parse(req.body);
    const updated = await prisma.organization.update({ where: { id: org.id }, data: { name: body.name } });
    await audit(req, 'company.renamed', { meta: { from: org.name, to: body.name } });
    return { id: updated.id, name: updated.name, slug: updated.slug };
  });

  app.post('/leave', async (req) => {
    const org = currentOrg(req);
    const ctx = authContext(req);
    if (ctx.role?.isOwner && (await countOwners(org.id)) <= 1) {
      throw new HttpError(409, 'You are the only owner. Make someone else an owner before leaving.');
    }
    await prisma.membership.delete({ where: { id: ctx.membershipId! } });
    await audit(req, 'member.left', { targetType: 'user', targetId: ctx.user.id });
    return { ok: true };
  });

  // ---- Members ----

  app.get('/members', { preHandler: can('team.view') }, async (req) => {
    const org = currentOrg(req);
    const ctx = authContext(req);
    const members = await prisma.membership.findMany({
      where: { orgId: org.id },
      include: {
        role: true,
        user: { select: { id: true, name: true, email: true, status: true, lastLoginAt: true, emailVerifiedAt: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    return {
      items: members.map((m) => ({
        id: m.id,
        joinedAt: m.createdAt,
        isYou: m.userId === ctx.user.id,
        user: { id: m.user.id, name: m.user.name, email: m.user.email, disabled: m.user.status !== 'active', lastLoginAt: m.user.lastLoginAt, emailVerified: !!m.user.emailVerifiedAt },
        role: { id: m.role.id, name: m.role.name, isOwner: m.role.key === OWNER_ROLE_KEY },
      })),
    };
  });

  app.patch('/members/:id', { preHandler: can('team.manage') }, async (req) => {
    const org = currentOrg(req);
    const ctx = authContext(req);
    const { id } = idParam.parse(req.params);
    const { roleId } = z.object({ roleId: z.string().min(1).max(50) }).parse(req.body);
    const member = await findMember(org.id, id);
    if (member.userId === ctx.user.id) throw new HttpError(403, "You can't change your own role. Ask another admin.");
    const role = await findRole(org.id, roleId);
    assertCanGrant(req, member.role, 'change the role of someone with');
    assertCanGrant(req, role, 'assign');
    if (member.role.key === OWNER_ROLE_KEY && role.key !== OWNER_ROLE_KEY && (await countOwners(org.id)) <= 1) {
      throw new HttpError(409, 'A company needs at least one owner');
    }
    await prisma.membership.update({ where: { id }, data: { roleId } });
    await audit(req, 'member.role_changed', { targetType: 'user', targetId: member.userId, meta: { email: member.user.email, from: member.role.name, to: role.name } });
    return { ok: true };
  });

  app.delete('/members/:id', { preHandler: can('team.manage') }, async (req, reply) => {
    const org = currentOrg(req);
    const ctx = authContext(req);
    const { id } = idParam.parse(req.params);
    const member = await findMember(org.id, id);
    if (member.userId === ctx.user.id) throw new HttpError(400, 'Use "Leave company" to remove yourself');
    assertCanGrant(req, member.role, 'remove someone with');
    if (member.role.key === OWNER_ROLE_KEY && (await countOwners(org.id)) <= 1) throw new HttpError(409, 'A company needs at least one owner');
    await prisma.membership.delete({ where: { id } });
    // Their sessions stay valid for other companies; access to this one ends on their next request.
    await audit(req, 'member.removed', { targetType: 'user', targetId: member.userId, meta: { email: member.user.email, role: member.role.name } });
    return reply.status(204).send();
  });

  // ---- Invites ----

  app.get('/invites', { preHandler: can('team.view') }, async (req) => {
    const org = currentOrg(req);
    const invites = await prisma.invite.findMany({ where: { orgId: org.id }, include: { role: { select: { id: true, name: true } } }, orderBy: { createdAt: 'desc' } });
    return { items: invites.map(serializeInvite) };
  });

  function sendInvite(req: FastifyRequest, org: { id: string; name: string }, inviteEmail: string, roleId: string) {
    const { user } = authContext(req);
    return issueInvite({ orgId: org.id, orgName: org.name, email: inviteEmail, roleId, inviter: user, log: (err) => req.log.error(err, 'invite email failed') });
  }

  app.post('/invites', { preHandler: can('team.manage'), config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const org = currentOrg(req);
    const body = z.object({ email, roleId: z.string().min(1).max(50) }).parse(req.body);
    const role = await findRole(org.id, body.roleId);
    assertCanGrant(req, role, 'invite people as');
    const already = await prisma.membership.findFirst({ where: { orgId: org.id, user: { email: body.email } }, select: { id: true } });
    if (already) throw new HttpError(409, `${body.email} is already a member of ${org.name}`);
    const pending = await prisma.invite.count({ where: { orgId: org.id } });
    if (pending >= 200) throw new HttpError(409, 'Too many pending invitations. Cancel some first.');
    const result = await sendInvite(req, org, body.email, role.id);
    await audit(req, 'invite.sent', { targetType: 'invite', targetId: result.id, meta: { email: body.email, role: role.name } });
    return reply.status(201).send(result);
  });

  app.post('/invites/:id/resend', { preHandler: can('team.manage'), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const org = currentOrg(req);
    const { id } = idParam.parse(req.params);
    const invite = await prisma.invite.findFirst({ where: { id, orgId: org.id }, include: { role: true } });
    if (!invite) throw notFound('Invitation');
    assertCanGrant(req, invite.role, 'invite people as');
    const result = await sendInvite(req, org, invite.email, invite.roleId);
    await audit(req, 'invite.resent', { targetType: 'invite', targetId: id, meta: { email: invite.email } });
    return result;
  });

  app.delete('/invites/:id', { preHandler: can('team.manage') }, async (req, reply) => {
    const org = currentOrg(req);
    const { id } = idParam.parse(req.params);
    const invite = await prisma.invite.findFirst({ where: { id, orgId: org.id } });
    if (!invite) throw notFound('Invitation');
    await prisma.invite.delete({ where: { id } });
    await audit(req, 'invite.cancelled', { targetType: 'invite', targetId: id, meta: { email: invite.email } });
    return reply.status(204).send();
  });

  // ---- Roles ----

  app.get('/roles', { preHandler: can('team.view') }, async (req) => {
    const org = currentOrg(req);
    const roles = await prisma.role.findMany({
      where: { orgId: org.id },
      include: { _count: { select: { members: true, invites: true } } },
      orderBy: { createdAt: 'asc' },
    });
    // Owner first, then the rest in creation order.
    roles.sort((a, b) => Number(b.key === OWNER_ROLE_KEY) - Number(a.key === OWNER_ROLE_KEY));
    return { items: roles.map(serializeRole), permissions: PERMISSIONS };
  });

  function checkedPermissions(req: FastifyRequest, input: string[]): Permission[] {
    const unknown = input.filter((p) => !(p in PERMISSIONS));
    if (unknown.length) throw new HttpError(400, `Unknown permission: ${unknown.join(', ')}`);
    const perms = normalizePermissions(input);
    if (!perms.length) throw new HttpError(400, 'Pick at least one permission');
    const ctx = authContext(req);
    const missing = ctx.role?.isOwner ? [] : perms.filter((p) => !ctx.permissions.has(p));
    if (missing.length) throw new HttpError(403, `You can't grant permissions you don't have: ${missing.map((p) => PERMISSIONS[p].label).join(', ')}`);
    return perms;
  }

  app.post('/roles', { preHandler: can('roles.manage') }, async (req, reply) => {
    const org = currentOrg(req);
    const body = roleBody.parse(req.body);
    const permissions = checkedPermissions(req, body.permissions);
    if ((await prisma.role.count({ where: { orgId: org.id } })) >= 50) throw new HttpError(409, 'A company can have at most 50 roles');
    try {
      const role = await prisma.role.create({ data: { orgId: org.id, name: body.name, description: body.description, permissions: JSON.stringify(permissions) } });
      await audit(req, 'role.created', { targetType: 'role', targetId: role.id, meta: { name: role.name, permissions } });
      return reply.status(201).send(serializeRole(role));
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, `A role named "${body.name}" already exists`);
      throw err;
    }
  });

  app.put('/roles/:id', { preHandler: can('roles.manage') }, async (req) => {
    const org = currentOrg(req);
    const { id } = idParam.parse(req.params);
    const role = await findRole(org.id, id);
    if (role.key === OWNER_ROLE_KEY) throw new HttpError(403, 'The Owner role always has every permission and cannot be edited');
    assertCanGrant(req, role, 'edit');
    const body = roleBody.parse(req.body);
    const permissions = checkedPermissions(req, body.permissions);
    try {
      const updated = await prisma.role.update({
        where: { id },
        data: { name: body.name, description: body.description, permissions: JSON.stringify(permissions) },
        include: { _count: { select: { members: true, invites: true } } },
      });
      const before = parsePermissions(role.permissions);
      await audit(req, 'role.updated', {
        targetType: 'role',
        targetId: id,
        meta: {
          name: updated.name,
          ...(role.name !== updated.name ? { renamedFrom: role.name } : {}),
          added: permissions.filter((p) => !before.includes(p)),
          removed: before.filter((p) => !permissions.includes(p)),
        },
      });
      return serializeRole(updated);
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, `A role named "${body.name}" already exists`);
      throw err;
    }
  });

  app.delete('/roles/:id', { preHandler: can('roles.manage') }, async (req, reply) => {
    const org = currentOrg(req);
    const { id } = idParam.parse(req.params);
    const role = await findRole(org.id, id);
    if (role.key === OWNER_ROLE_KEY) throw new HttpError(403, 'The Owner role cannot be deleted');
    assertCanGrant(req, role, 'delete');
    const [members, invites] = await Promise.all([prisma.membership.count({ where: { roleId: id } }), prisma.invite.count({ where: { roleId: id } })]);
    if (members || invites) {
      throw new HttpError(409, `"${role.name}" is still used by ${members} member(s) and ${invites} pending invite(s). Move them to another role first.`);
    }
    await prisma.role.delete({ where: { id } });
    await audit(req, 'role.deleted', { targetType: 'role', targetId: id, meta: { name: role.name } });
    return reply.status(204).send();
  });

  // ---- Activity log ----

  app.get('/audit', { preHandler: can('audit.view') }, async (req) => {
    const org = currentOrg(req);
    const q = z
      .object({
        page: z.coerce.number().int().min(1).max(10_000).default(1),
        pageSize: z.coerce.number().int().min(10).max(100).default(50),
        action: z.string().max(60).optional(),
        actor: z.string().max(254).optional(),
      })
      .parse(req.query);
    const where = {
      orgId: org.id,
      ...(q.action ? { action: { startsWith: q.action } } : {}),
      ...(q.actor ? { actorEmail: { contains: q.actor.toLowerCase() } } : {}),
    };
    const [total, rows] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    ]);
    return {
      total,
      page: q.page,
      pageSize: q.pageSize,
      items: rows.map((r) => ({ id: r.id, action: r.action, actorEmail: r.actorEmail, targetType: r.targetType, targetId: r.targetId, meta: JSON.parse(r.meta) as unknown, ip: r.ip, createdAt: r.createdAt })),
    };
  });
};
