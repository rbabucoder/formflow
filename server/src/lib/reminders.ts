import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { mailer } from './notify.js';

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Emails each assignee about follow-ups that are now due, once per follow-up. */
export async function sendDueReminders(now = new Date()): Promise<number> {
  const due = await prisma.followUp.findMany({
    where: { doneAt: null, remindedAt: null, assigneeId: { not: null }, dueAt: { lte: now } },
    include: { submission: { select: { id: true, leadName: true, leadEmail: true, leadPhone: true, form: { select: { name: true } } } } },
    orderBy: { dueAt: 'asc' },
    take: 200,
  });
  if (!due.length) return 0;
  const users = new Map(
    (await prisma.user.findMany({ where: { id: { in: [...new Set(due.map((d) => d.assigneeId!))] }, status: 'active' }, select: { id: true, email: true, name: true } })).map((u) => [u.id, u]),
  );
  const fmt = new Intl.DateTimeFormat('en-IN', { timeZone: config.APP_TIMEZONE, dateStyle: 'medium', timeStyle: 'short' });
  let sent = 0;
  for (const f of due) {
    const user = users.get(f.assigneeId!);
    // Mark first, so a mail failure never makes the job resend forever.
    await prisma.followUp.update({ where: { id: f.id }, data: { remindedAt: now } });
    if (!user) continue;
    const who = f.submission.leadName || f.submission.leadEmail || f.submission.leadPhone || 'a lead';
    const url = `${config.dashboardUrl}/leads?lead=${f.submission.id}`;
    const subject = `Follow-up due: ${who}`.replace(/[\r\n]+/g, ' ').slice(0, 200);
    const lines = [`Lead: ${who}`, `Form: ${f.submission.form.name}`, `Due: ${fmt.format(f.dueAt)}`, ...(f.note ? [`Note: ${f.note}`] : []), '', `Open the lead: ${url}`];
    try {
      await mailer.send({
        to: [user.email],
        subject,
        text: lines.join('\n'),
        html: `<div style="font-family:sans-serif">${lines.slice(0, -2).map((l) => `<p style="margin:4px 0">${escapeHtml(l)}</p>`).join('')}<p><a href="${escapeHtml(url)}">Open the lead</a></p></div>`,
      });
      sent++;
    } catch {
      /* SMTP down: the in-app badge still shows it */
    }
  }
  return sent;
}

export function startReminderJob(log: FastifyBaseLogger): () => void {
  const run = () =>
    sendDueReminders()
      .then((n) => {
        if (n) log.info({ sent: n }, 'Sent follow-up reminders');
      })
      .catch((err) => log.error(err));
  const timer = setInterval(run, 5 * 60_000);
  timer.unref();
  run();
  return () => clearInterval(timer);
}
