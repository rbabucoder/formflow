import { prisma } from '../db.js';
import { sourceLabel, type LeadMeta } from './leads.js';
import { newWebhookSecret } from './webhooks.js';

/** Computes `source` / `utmCampaign` for submissions stored before those columns existed. Batched, idempotent. */
export async function backfillSubmissionSources(batchSize = 500): Promise<number> {
  let total = 0;
  for (;;) {
    const rows = await prisma.submission.findMany({ where: { source: null }, select: { id: true, meta: true }, take: batchSize });
    if (!rows.length) return total;
    await prisma.$transaction(
      rows.map((r) => {
        let meta: LeadMeta = {};
        try {
          meta = JSON.parse(r.meta) as LeadMeta;
        } catch {
          /* bad JSON → Direct */
        }
        return prisma.submission.update({
          where: { id: r.id },
          data: { source: sourceLabel(meta), utmCampaign: meta.utm_campaign ?? null },
        });
      }),
    );
    total += rows.length;
    if (rows.length < batchSize) return total;
  }
}

/** Moves the old single per-form webhook (Form.webhookUrl/webhookSecret) into a Webhook row, once. */
export async function migrateLegacyWebhooks(): Promise<number> {
  const forms = await prisma.form.findMany({ where: { webhookUrl: { not: null } }, select: { id: true, webhookUrl: true, webhookSecret: true } });
  for (const f of forms) {
    await prisma.$transaction([
      prisma.webhook.create({ data: { formId: f.id, url: f.webhookUrl!, secret: f.webhookSecret ?? newWebhookSecret(), name: 'Webhook' } }),
      prisma.form.update({ where: { id: f.id }, data: { webhookUrl: null, webhookSecret: null } }),
    ]);
  }
  return forms.length;
}
