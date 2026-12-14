import { config } from '../config.js';
import { prisma } from '../db.js';
import { randomToken, sha256 } from './crypto.js';
import { mailer } from './notify.js';

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ').slice(0, 200);

export const TOKEN_TTL = {
  password_reset: 60 * 60 * 1000, // 1 hour
  email_verify: 3 * 24 * 60 * 60 * 1000, // 3 days
} as const;
export type AuthTokenType = keyof typeof TOKEN_TTL;

export const dashboardLink = (path: string) => `${config.dashboardUrl}${path}`;

/** Issues a single-use token (older unused ones of the same type are invalidated). Returns the raw token. */
export async function issueAuthToken(userId: string, type: AuthTokenType): Promise<string> {
  const token = randomToken(32);
  await prisma.$transaction([
    prisma.authToken.deleteMany({ where: { userId, type, usedAt: null } }),
    prisma.authToken.create({ data: { userId, type, tokenHash: sha256(token), expiresAt: new Date(Date.now() + TOKEN_TTL[type]) } }),
  ]);
  return token;
}

/** Marks a token used and returns its user id, or null if it's unknown, used or expired. Atomic: a token works once. */
export async function consumeAuthToken(token: string, type: AuthTokenType): Promise<string | null> {
  const row = await prisma.authToken.findUnique({ where: { tokenHash: sha256(token) } });
  if (!row || row.type !== type || row.usedAt || row.expiresAt < new Date()) return null;
  const claimed = await prisma.authToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
  return claimed.count === 1 ? row.userId : null;
}

function layout(title: string, paragraphs: string[], button?: { label: string; url: string }, footer?: string) {
  const text = [title, '', ...paragraphs, ...(button ? ['', `${button.label}: ${button.url}`] : []), ...(footer ? ['', footer] : [])].join('\n');
  const html =
    `<div style="font-family:system-ui,sans-serif;max-width:520px;margin:0 auto;color:#111827">` +
    `<h2 style="font-size:20px">${escapeHtml(title)}</h2>` +
    paragraphs.map((p) => `<p style="line-height:1.5">${escapeHtml(p)}</p>`).join('') +
    (button
      ? `<p style="margin:24px 0"><a href="${escapeHtml(button.url)}" style="background:#4f46e5;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">${escapeHtml(button.label)}</a></p>` +
        `<p style="color:#6b7280;font-size:13px">Or paste this link into your browser:<br>${escapeHtml(button.url)}</p>`
      : '') +
    (footer ? `<p style="color:#6b7280;font-size:13px">${escapeHtml(footer)}</p>` : '') +
    `</div>`;
  return { text, html };
}

export async function sendInviteEmail(input: { to: string; orgName: string; roleName: string; inviterName: string; token: string }) {
  const url = dashboardLink(`/invite/${input.token}`);
  await mailer.send({
    to: [input.to],
    subject: oneLine(`${input.inviterName} invited you to ${input.orgName} on FormFlow`),
    ...layout(
      `Join ${input.orgName} on FormFlow`,
      [`${input.inviterName} has invited you to join ${input.orgName} as ${input.roleName}.`],
      { label: 'Accept invitation', url },
      `This invitation expires in ${config.INVITE_TTL_DAYS} days. If you weren't expecting it, you can ignore this email.`,
    ),
  });
  return url;
}

export async function sendPasswordResetEmail(to: string, token: string) {
  const url = dashboardLink(`/reset-password/${token}`);
  await mailer.send({
    to: [to],
    subject: 'Reset your FormFlow password',
    ...layout(
      'Reset your password',
      ['Someone (hopefully you) asked to reset the password for this FormFlow account.'],
      { label: 'Choose a new password', url },
      "This link works once and expires in 1 hour. If you didn't ask for it, ignore this email: your password stays the same.",
    ),
  });
  return url;
}

export async function sendVerifyEmail(to: string, token: string) {
  const url = dashboardLink(`/verify-email/${token}`);
  await mailer.send({
    to: [to],
    subject: 'Confirm your email for FormFlow',
    ...layout('Confirm your email address', ['Confirm this address to finish setting up your FormFlow account.'], { label: 'Confirm email', url }, 'This link expires in 3 days.'),
  });
  return url;
}

export async function sendPasswordChangedEmail(to: string) {
  await mailer.send({
    to: [to],
    subject: 'Your FormFlow password was changed',
    ...layout('Your password was changed', [
      'The password for your FormFlow account was just changed and all other sessions were signed out.',
      "If this wasn't you, reset your password right away and tell your company admin.",
    ], { label: 'Reset password', url: dashboardLink('/forgot-password') }),
  });
}

export async function sendAccountLockedEmail(to: string, minutes: number) {
  await mailer.send({
    to: [to],
    subject: 'FormFlow: sign-in locked after failed attempts',
    ...layout('Too many failed sign-in attempts', [
      `Your account was locked for ${minutes} minutes after several wrong passwords.`,
      "If this wasn't you, someone may be guessing your password. Resetting it will also unlock the account.",
    ], { label: 'Reset password', url: dashboardLink('/forgot-password') }),
  });
}
