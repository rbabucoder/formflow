import { config } from '../config.js';
import { prisma } from '../db.js';
import { sendInviteEmail } from './accountEmails.js';
import { randomToken, sha256 } from './crypto.js';

export function serializeInvite(i: { id: string; email: string; expiresAt: Date; createdAt: Date; role: { id: string; name: string } }) {
  return { id: i.id, email: i.email, role: i.role, expiresAt: i.expiresAt, createdAt: i.createdAt, expired: i.expiresAt < new Date() };
}

/**
 * Creates (or refreshes, with a new token and expiry) the invitation for this email and emails it.
 * Without SMTP the link can't be emailed, so it is returned for the admin to share by hand.
 */
export async function issueInvite(input: {
  orgId: string;
  orgName: string;
  email: string;
  roleId: string;
  inviter: { id: string; name: string };
  log: (err: unknown) => void;
}) {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + config.INVITE_TTL_DAYS * 24 * 60 * 60 * 1000);
  const data = { roleId: input.roleId, tokenHash: sha256(token), expiresAt, invitedById: input.inviter.id };
  const invite = await prisma.invite.upsert({
    where: { orgId_email: { orgId: input.orgId, email: input.email } },
    create: { orgId: input.orgId, email: input.email, ...data },
    update: data,
    include: { role: { select: { id: true, name: true } } },
  });
  let url: string | null = null;
  try {
    url = await sendInviteEmail({ to: input.email, orgName: input.orgName, roleName: invite.role.name, inviterName: input.inviter.name, token });
  } catch (err) {
    input.log(err);
  }
  const smtp = !!config.SMTP_URL;
  return { ...serializeInvite(invite), emailSent: smtp && !!url, inviteUrl: smtp ? undefined : (url ?? undefined) };
}
