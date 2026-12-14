import nodemailer, { type Transporter } from 'nodemailer';
import { config } from '../config.js';
import { runInBackground } from './background.js';
import type { FormField } from './fields.js';
import { sourceLabel, type LeadMeta } from './leads.js';

export interface MailMessage {
  to: string[];
  subject: string;
  text: string;
  html: string;
}

let transport: Transporter | null | undefined;
function getTransport(): Transporter | null {
  if (transport === undefined) transport = config.SMTP_URL ? nodemailer.createTransport(config.SMTP_URL) : null;
  return transport;
}

/** Swappable in tests. Without SMTP configured, development prints emails instead of sending. */
export const mailer = {
  async send(msg: MailMessage): Promise<void> {
    const t = getTransport();
    if (!t) {
      if (!config.isProd && config.NODE_ENV !== 'test') {
        console.info(`\n[email - SMTP_URL not set, not sent]\nTo: ${msg.to.join(', ')}\nSubject: ${msg.subject}\n\n${msg.text}\n`);
      }
      return;
    }
    await t.sendMail({ from: config.MAIL_FROM, ...msg });
  },
};

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const display = (v: unknown) => (v == null || v === '' ? '—' : Array.isArray(v) ? v.join(', ') : String(v));

export function buildLeadEmail(input: {
  formName: string;
  fields: FormField[];
  data: Record<string, unknown>;
  meta: LeadMeta;
  website: string;
  dashboardUrl: string;
}): Omit<MailMessage, 'to'> {
  const rows: [string, string][] = [
    ...input.fields.map((f): [string, string] => [f.label, display(input.data[f.id])]),
    ['Website', input.website],
    ['Source', sourceLabel(input.meta)],
  ];
  if (input.meta.utm_campaign) rows.push(['Campaign', input.meta.utm_campaign]);
  if (input.meta.pageUrl) rows.push(['Page', input.meta.pageUrl]);

  // Strip CR/LF so a crafted form name can never inject email headers.
  const subject = `New response: ${input.formName}`.replace(/[\r\n]+/g, ' ').slice(0, 200);
  const text = `${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nView all responses: ${input.dashboardUrl}`;
  const html =
    `<h2 style="font-family:sans-serif">${escapeHtml(input.formName)}</h2>` +
    `<table style="font-family:sans-serif;border-collapse:collapse">` +
    rows
      .map(
        ([k, v]) =>
          `<tr><td style="padding:6px 12px 6px 0;color:#6b7280;vertical-align:top">${escapeHtml(k)}</td><td style="padding:6px 0">${escapeHtml(v)}</td></tr>`,
      )
      .join('') +
    `</table><p style="font-family:sans-serif"><a href="${escapeHtml(input.dashboardUrl)}">View all responses</a></p>`;
  return { subject, text, html };
}

export function queueLeadEmail(to: string[], message: Omit<MailMessage, 'to'>, log?: (err: unknown) => void): void {
  if (!to.length) return;
  runInBackground(() => mailer.send({ ...message, to }), log);
}
