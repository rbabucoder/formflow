import type { Prisma } from '@prisma/client';
import { prisma } from '../db.js';
import type { FormField } from './fields.js';

export const LEAD_STATUSES = ['new', 'contacted', 'interested', 'converted', 'lost'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];
export const STATUS_LABELS: Record<LeadStatus, string> = {
  new: 'New',
  contacted: 'Contacted',
  interested: 'Interested',
  converted: 'Converted',
  lost: 'Lost',
};

export const ACTIVITY_TYPES = ['note', 'call', 'email', 'meeting', 'whatsapp'] as const;

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export function normalizeEmail(v: string): string | null {
  const s = v.trim().toLowerCase();
  return s && s.includes('@') ? s.slice(0, 254) : null;
}

/** Last 10 digits, so "+91 98765-43210" and "09876543210" are the same person. */
export function normalizePhone(v: string): string | null {
  const digits = v.replace(/\D/g, '');
  if (digits.length < 6) return null;
  return digits.length > 10 ? digits.slice(-10) : digits;
}

/** Picks the lead's name, email and phone out of a submission, from field types and labels. */
export function extractContact(fields: FormField[], data: Record<string, unknown>) {
  let email: string | null = null;
  let phone: string | null = null;
  let name = '';
  let first = '';
  let last = '';
  for (const f of fields) {
    const v = str(data[f.id]);
    if (!v) continue;
    const key = `${f.id} ${f.label}`.toLowerCase();
    if (!email && f.type === 'email') email = normalizeEmail(v);
    else if (!phone && f.type === 'phone') phone = normalizePhone(v);
    else if (f.type === 'text') {
      if (!first && /first/.test(key) && /name/.test(key)) first = v;
      else if (!last && /(last|sur)/.test(key) && /name/.test(key)) last = v;
      else if (!name && /name/.test(key) && !/(company|business|org|school|college|father|mother|user)/.test(key)) name = v;
      else if (!phone && /(phone|mobile|whatsapp|contact no)/.test(key)) phone = normalizePhone(v);
      else if (!email && /e-?mail/.test(key)) email = normalizeEmail(v);
    }
  }
  if (!name && (first || last)) name = `${first} ${last}`.trim();
  return { name: name.slice(0, 120), email, phone };
}

type Tx = Prisma.TransactionClient | typeof prisma;

/** Finds or creates the company's contact for this person (matched by email, then phone). */
async function upsertContact(tx: Tx, orgId: string, c: { name: string; email: string | null; phone: string | null }) {
  if (!c.email && !c.phone) return null;
  const existing = await tx.contact.findFirst({
    where: { orgId, OR: [...(c.email ? [{ email: c.email }] : []), ...(c.phone ? [{ phone: c.phone }] : [])] },
  });
  if (existing) {
    const patch: Prisma.ContactUpdateInput = {};
    if (!existing.name && c.name) patch.name = c.name;
    // Fill a missing email/phone unless another contact already owns it.
    if (!existing.email && c.email && !(await tx.contact.findFirst({ where: { orgId, email: c.email }, select: { id: true } }))) patch.email = c.email;
    if (!existing.phone && c.phone && !(await tx.contact.findFirst({ where: { orgId, phone: c.phone }, select: { id: true } }))) patch.phone = c.phone;
    return tx.contact.update({ where: { id: existing.id }, data: { ...patch, updatedAt: new Date() } });
  }
  return tx.contact.create({ data: { orgId, name: c.name, email: c.email, phone: c.phone } });
}

/** Turns a fresh submission into a CRM lead: contact link, searchable name/email/phone, first timeline entry. */
export async function captureLead(
  submission: { id: string; data: string; createdAt: Date },
  form: { orgId: string; fields: FormField[] },
  opts: { activity?: boolean } = { activity: true },
): Promise<void> {
  const data = JSON.parse(submission.data) as Record<string, unknown>;
  const c = extractContact(form.fields, data);
  let contactId: string | null = null;
  for (let attempt = 0; attempt < 2 && !contactId; attempt++) {
    try {
      contactId = (await upsertContact(prisma, form.orgId, c))?.id ?? null;
      break;
    } catch {
      // Unique race with a parallel submission from the same person: the second pass finds it.
    }
  }
  await prisma.submission.update({
    where: { id: submission.id },
    data: { leadName: c.name || null, leadEmail: c.email, leadPhone: c.phone, contactId },
  });
  if (opts.activity !== false) {
    await prisma.leadActivity.create({
      data: { orgId: form.orgId, submissionId: submission.id, type: 'created', body: 'Lead captured from form submission', createdAt: submission.createdAt },
    });
  }
}

/** Fills CRM columns for submissions saved before the CRM existed. Batched, idempotent (runs at startup). */
export async function backfillLeads(batchSize = 300): Promise<number> {
  let total = 0;
  const formCache = new Map<string, { orgId: string; fields: FormField[] }>();
  for (;;) {
    const rows = await prisma.submission.findMany({
      where: { leadName: null, leadEmail: null, leadPhone: null, contactId: null, activities: { none: {} } },
      select: { id: true, data: true, createdAt: true, formId: true, form: { select: { orgId: true, fields: true } } },
      take: batchSize,
    });
    if (!rows.length) return total;
    for (const r of rows) {
      let form = formCache.get(r.formId);
      if (!form) {
        form = { orgId: r.form.orgId, fields: JSON.parse(r.form.fields) as FormField[] };
        formCache.set(r.formId, form);
      }
      await captureLead(r, form);
    }
    total += rows.length;
    if (rows.length < batchSize) return total;
  }
}

/** Recomputes the lead's earliest open follow-up. */
export async function syncNextFollowUp(submissionId: string): Promise<void> {
  const next = await prisma.followUp.findFirst({ where: { submissionId, doneAt: null }, orderBy: { dueAt: 'asc' }, select: { dueAt: true } });
  await prisma.submission.update({ where: { id: submissionId }, data: { nextFollowUpAt: next?.dueAt ?? null } });
}
