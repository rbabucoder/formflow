import type { Prisma } from '@prisma/client';
import { prisma } from '../db.js';
import { randomToken } from './crypto.js';
import { DEFAULT_ROLES, OWNER_ROLE_KEY, parsePermissions, type Permission } from './permissions.js';

type Tx = Prisma.TransactionClient;

export function slugify(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base || 'company';
}

async function uniqueSlug(tx: Tx, name: string): Promise<string> {
  const base = slugify(name);
  if (!(await tx.organization.findUnique({ where: { slug: base }, select: { id: true } }))) return base;
  for (let i = 0; i < 5; i++) {
    const candidate = `${base}-${randomToken(4).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || i}`;
    if (!(await tx.organization.findUnique({ where: { slug: candidate }, select: { id: true } }))) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/** Creates a company with the default roles. If ownerId is given, that user becomes its Owner. */
export async function createOrganization(tx: Tx, input: { name: string; ownerId?: string }) {
  const org = await tx.organization.create({ data: { name: input.name, slug: await uniqueSlug(tx, input.name) } });
  let ownerRoleId = '';
  for (const r of DEFAULT_ROLES) {
    const role = await tx.role.create({
      data: { orgId: org.id, key: r.key ?? null, name: r.name, description: r.description, permissions: JSON.stringify(r.permissions) },
    });
    if (r.key === OWNER_ROLE_KEY) ownerRoleId = role.id;
  }
  if (input.ownerId) await tx.membership.create({ data: { orgId: org.id, userId: input.ownerId, roleId: ownerRoleId } });
  return { org, ownerRoleId };
}

export function ownerRole(orgId: string) {
  return prisma.role.findUniqueOrThrow({ where: { orgId_key: { orgId, key: OWNER_ROLE_KEY } } });
}

export async function countOwners(orgId: string, tx: Tx = prisma): Promise<number> {
  return tx.membership.count({ where: { orgId, role: { key: OWNER_ROLE_KEY }, user: { status: 'active' } } });
}

/** Email addresses of active members whose role grants a permission (for operational alerts). */
export async function memberEmailsWith(orgId: string, permission: Permission): Promise<string[]> {
  const members = await prisma.membership.findMany({
    where: { orgId, user: { status: 'active' } },
    select: { user: { select: { email: true } }, role: { select: { key: true, permissions: true } } },
  });
  return members
    .filter((m) => m.role.key === OWNER_ROLE_KEY || parsePermissions(m.role.permissions).includes(permission))
    .map((m) => m.user.email);
}
