/**
 * Creates a platform admin, or promotes an existing account.
 *   npm run admin:create -w server -- you@company.com "Your Name"
 * A new account gets a one-time link (valid 1 hour) to set its password; no password is ever printed or passed on the command line.
 */
import { issueAuthToken, dashboardLink } from '../lib/accountEmails.js';
import { hashPassword, randomToken } from '../lib/crypto.js';
import { prisma } from '../db.js';

const [rawEmail, ...nameParts] = process.argv.slice(2);
const email = rawEmail?.trim().toLowerCase();
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error('Usage: npm run admin:create -w server -- <email> [name]');
  process.exit(1);
}

const existing = await prisma.user.findUnique({ where: { email } });
if (existing) {
  await prisma.user.update({ where: { id: existing.id }, data: { isPlatformAdmin: true, status: 'active' } });
  await prisma.auditLog.create({ data: { orgId: null, actorEmail: 'cli', action: 'admin.admin_granted', targetType: 'user', targetId: existing.id, meta: JSON.stringify({ email }) } });
  console.log(`${email} is now a platform admin. Sign in with the existing password.`);
} else {
  const name = nameParts.join(' ').trim() || email.split('@')[0]!;
  // Unusable random password until the owner sets their own through the link.
  const user = await prisma.user.create({
    data: { email, name, passwordHash: await hashPassword(randomToken(32)), isPlatformAdmin: true, emailVerifiedAt: new Date() },
  });
  await prisma.auditLog.create({ data: { orgId: null, actorEmail: 'cli', action: 'admin.admin_created', targetType: 'user', targetId: user.id, meta: JSON.stringify({ email }) } });
  const token = await issueAuthToken(user.id, 'password_reset');
  console.log(`Created platform admin ${email}.`);
  console.log(`Set the password within 1 hour: ${dashboardLink(`/reset-password/${token}`)}`);
  console.log('(Expired? Use "Forgot password" on the sign-in page.)');
}
await prisma.$disconnect();
