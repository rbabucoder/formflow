import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { FormField } from './fields.js';

// ---------- Availability (schedule & limits) ----------

export type Availability = 'open' | 'paused' | 'scheduled' | 'closed' | 'full';

export function formAvailability(
  form: { isActive: boolean; opensAt: Date | null; closesAt: Date | null; maxSubmissions: number | null },
  submissionCount: number,
  now = new Date(),
): Availability {
  if (!form.isActive) return 'paused';
  if (form.opensAt && now < form.opensAt) return 'scheduled';
  if (form.closesAt && now >= form.closesAt) return 'closed';
  if (form.maxSubmissions != null && submissionCount >= form.maxSubmissions) return 'full';
  return 'open';
}

// ---------- Duplicate prevention ----------

export const DEDUPE_TYPES: ReadonlySet<FormField['type']> = new Set(['email', 'phone', 'text']);

/** Normalizes so "Riya@Mail.com " == "riya@mail.com" and "+91 98765-43210" == "9876543210". */
export function normalizeForDedupe(type: FormField['type'], value: string): string {
  const v = value.trim().toLowerCase();
  if (type === 'phone') {
    const digits = v.replace(/\D/g, '');
    return digits.length > 10 ? digits.slice(-10) : digits;
  }
  return v.replace(/\s+/g, ' ');
}

export function dedupeKeys(fields: FormField[], dedupeFieldIds: string[], data: Record<string, unknown>) {
  const keys: { fieldId: string; valueHash: string }[] = [];
  for (const id of dedupeFieldIds) {
    const field = fields.find((f) => f.id === id);
    const value = data[id];
    if (!field || typeof value !== 'string' || !value.trim()) continue;
    const valueHash = createHash('sha256').update(normalizeForDedupe(field.type, value)).digest('hex');
    keys.push({ fieldId: id, valueHash });
  }
  return keys;
}

// ---------- Lead source (UTM) ----------

const short = z.string().trim().max(200).optional();

/** Sent by the widget from the host page. Every value is optional and length-capped. */
export const leadMetaSchema = z
  .object({
    utm_source: short,
    utm_medium: short,
    utm_campaign: short,
    utm_term: short,
    utm_content: short,
    pageUrl: z.string().trim().max(1000).optional(),
    referrer: z.string().trim().max(1000).optional(),
  })
  .strict();
export type LeadMeta = z.infer<typeof leadMetaSchema>;

/** Keeps only scheme+host+path of URLs (drops query strings that may carry personal data). */
function cleanUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    return `${u.origin}${u.pathname}`.slice(0, 500);
  } catch {
    return undefined;
  }
}

export function cleanLeadMeta(meta: LeadMeta | undefined): LeadMeta {
  if (!meta) return {};
  const out: LeadMeta = {};
  for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'] as const) {
    if (meta[k]) out[k] = meta[k];
  }
  const pageUrl = cleanUrl(meta.pageUrl);
  const referrer = cleanUrl(meta.referrer);
  if (pageUrl) out.pageUrl = pageUrl;
  if (referrer && referrer !== pageUrl) out.referrer = referrer;
  return out;
}

/** One human label for the lead's source: "google / cpc", or the referring site, or "Direct". */
export function sourceLabel(meta: LeadMeta): string {
  if (meta.utm_source) return meta.utm_medium ? `${meta.utm_source} / ${meta.utm_medium}` : meta.utm_source;
  if (meta.referrer) {
    try {
      return new URL(meta.referrer).hostname.replace(/^www\./, '');
    } catch {
      /* fall through */
    }
  }
  return 'Direct';
}
