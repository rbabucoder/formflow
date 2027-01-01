import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { isUniqueViolation, prisma } from '../db.js';
import { checkOrigin } from '../lib/domains.js';
import { HttpError } from '../lib/errors.js';
import { captchaBits, checkPow, isTokenUsed, markTokenUsed, releaseToken } from '../lib/captcha.js';
import { buildSubmissionSchema, formatSubmissionErrors, HONEYPOT_KEY, META_KEY, POW_KEY, TOKEN_KEY, toPublicField, type FormField } from '../lib/fields.js';
import { issueFormToken, verifyFormToken } from '../lib/formToken.js';
import { cleanLeadMeta, dedupeKeys, formAvailability, sourceLabel, type Availability, type LeadMeta } from '../lib/leads.js';
import { buildLeadEmail, queueLeadEmail } from '../lib/notify.js';
import { enqueueSubmissionEvent } from '../lib/webhooks.js';
import { captureLead } from '../lib/crm.js';
import { bumpStat } from '../lib/stats.js';

const keyParam = z.object({ key: z.string().min(1).max(64) });

/** Browsers send Origin on cross-origin requests; fall back to Referer for same-origin GETs. */
function requestOrigin(req: FastifyRequest): string | null {
  const origin = req.headers.origin;
  if (origin && origin !== 'null') return origin;
  const referer = req.headers.referer;
  if (!referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}

/**
 * Endpoints the embeddable widget calls from customers' websites.
 *
 * CORS headers are sent to any origin, but they only let the page read the response.
 * The real gate is the server-side Origin check against the form owner's verified domains:
 * requests from unverified sites are rejected and nothing is stored.
 * No cookies are ever accepted here (no Access-Control-Allow-Credentials).
 */
export const publicRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('onSend', async (req, reply, payload) => {
    const origin = req.headers.origin;
    if (origin) {
      reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Vary', 'Origin');
    }
    reply.header('Cross-Origin-Resource-Policy', 'cross-origin');
    reply.header('Cache-Control', 'no-store');
    return payload;
  });

  app.options('/*', async (_req, reply) => {
    return reply
      .header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      .header('Access-Control-Allow-Headers', 'Content-Type')
      .header('Access-Control-Max-Age', '600')
      .status(204)
      .send();
  });

  async function loadAuthorizedForm(req: FastifyRequest) {
    const { key } = keyParam.parse(req.params);
    const form = await prisma.form.findUnique({ where: { publicKey: key }, include: { _count: { select: { submissions: true } }, org: { select: { status: true } } } });
    // A suspended company's forms stop working everywhere.
    if (!form || !form.isActive || form.org.status !== 'active') throw new HttpError(404, 'This form is not available');

    let domains = await prisma.domain.findMany({
      where: { orgId: form.orgId, verifiedAt: { not: null } },
      select: { hostname: true, includeSubdomains: true },
    });
    // Per-form restriction: if the owner picked specific domains, only those count.
    const allowedHosts = JSON.parse(form.allowedHosts) as string[];
    if (allowedHosts.length) domains = domains.filter((d) => allowedHosts.includes(d.hostname));

    const check = checkOrigin(requestOrigin(req), domains, {
      allowLocalhost: config.ALLOW_LOCALHOST_ORIGINS,
      requireHttps: config.isProd,
    });
    if (!check.allowed || !check.host) {
      throw new HttpError(403, `This form is not allowed on ${check.host ?? 'this website'}. The owner must verify the domain first.`);
    }
    const availability = formAvailability(form, form._count.submissions);
    return { form, fields: JSON.parse(form.fields) as FormField[], originHost: check.host, availability };
  }

  function closedText(form: { closedMessage: string; opensAt: Date | null }, availability: Availability) {
    return availability === 'scheduled' ? 'This form is not open yet.' : form.closedMessage;
  }

  app.get('/forms/:key', async (req) => {
    const { form, fields, availability } = await loadAuthorizedForm(req);
    if (availability !== 'open') {
      return { name: form.name, closed: true, message: closedText(form, availability), opensAt: availability === 'scheduled' ? form.opensAt : null };
    }
    bumpStat(form.id, 'views');
    return {
      name: form.name,
      fields: fields.map(toPublicField),
      submitLabel: form.submitLabel,
      successMessage: form.successMessage,
      token: issueFormToken(form.id),
      // The widget solves this in the background while the visitor types (lib/captcha.ts).
      captcha:
        form.captcha && captchaBits() > 0
          ? { bits: captchaBits(), style: form.captchaStyle, label: form.captchaStyle === 'checkbox' ? form.captchaLabel : undefined }
          : null,
    };
  });

  /** The widget reports when a visitor starts filling the form, so analytics can show incomplete submissions. */
  app.post('/forms/:key/events', { bodyLimit: 1024, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { type } = z.object({ type: z.enum(['start']) }).parse(req.body ?? {});
    const { form, availability } = await loadAuthorizedForm(req);
    if (availability === 'open' && type === 'start') bumpStat(form.id, 'starts');
    return reply.status(204).send();
  });

  app.post(
    '/forms/:key/submissions',
    { bodyLimit: 64 * 1024, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { form, fields, originHost, availability } = await loadAuthorizedForm(req);
      if (availability !== 'open') throw new HttpError(410, closedText(form, availability), { code: 'form_closed' });

      if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
        throw new HttpError(400, 'Invalid submission');
      }
      const body = req.body as Record<string, unknown>;
      const token = verifyFormToken(form.id, body[TOKEN_KEY]);
      if (token === 'invalid' || token === 'expired') {
        // The widget reloads the form (new token) and retries once on this code.
        throw new HttpError(400, 'This form has expired. Please reload the page and try again.', { code: 'form_expired' });
      }

      // Invisible captcha: a solved token is good for one submission. It is claimed now, so parallel replays fail,
      // and given back below if the visitor only has to fix something and send again.
      const tokenStr = body[TOKEN_KEY] as string;
      const needsCaptcha = form.captcha && captchaBits() > 0;
      if (needsCaptcha) {
        if (isTokenUsed(tokenStr)) throw new HttpError(400, 'This form has expired. Please reload the page and try again.', { code: 'form_expired' });
        if (!checkPow(tokenStr, body[POW_KEY])) {
          req.log.info({ formId: form.id }, 'captcha check failed');
          throw new HttpError(400, 'The spam check did not pass. Please reload the page and try again.', { code: 'captcha_failed' });
        }
        markTokenUsed(tokenStr);
      }
      const giveBack = () => needsCaptcha && releaseToken(tokenStr);

      const result = buildSubmissionSchema(fields).safeParse(body);
      if (!result.success) {
        giveBack();
        throw new HttpError(400, 'Please fix the highlighted fields', { fields: formatSubmissionErrors(result.error) });
      }

      const { [HONEYPOT_KEY]: honeypot, [TOKEN_KEY]: _token, [POW_KEY]: _pow, [META_KEY]: rawMeta, ...data } = result.data;
      const success = () => reply.status(201).send({ ok: true, message: form.successMessage });

      // Bots fill hidden fields or submit faster than a human can. Pretend success so they don't adapt, but store nothing.
      if (honeypot || token === 'too_fast') {
        req.log.info({ formId: form.id, reason: honeypot ? 'honeypot' : 'too_fast' }, 'spam submission dropped');
        return success();
      }

      const meta = cleanLeadMeta(rawMeta as LeadMeta | undefined);
      const keys = dedupeKeys(fields, JSON.parse(form.dedupeFields) as string[], data);

      let submission;
      try {
        submission = await prisma.$transaction(async (tx) => {
          const created = await tx.submission.create({
            data: {
              formId: form.id,
              data: JSON.stringify(data),
              meta: JSON.stringify(meta),
              source: sourceLabel(meta),
              utmCampaign: meta.utm_campaign ?? null,
              originHost,
              userAgent: req.headers['user-agent']?.slice(0, 300) ?? null,
            },
          });
          // Unique index on (formId, fieldId, valueHash): a duplicate throws and rolls back the whole submission.
          if (keys.length) await tx.submissionKey.createMany({ data: keys.map((k) => ({ ...k, formId: form.id, submissionId: created.id })) });
          return created;
        });
      } catch (err) {
        giveBack();
        if (!isUniqueViolation(err)) throw err;
        const existing = await prisma.submissionKey.findMany({
          where: { formId: form.id, OR: keys.map((k) => ({ fieldId: k.fieldId, valueHash: k.valueHash })) },
          select: { fieldId: true },
        });
        const dupFields = existing.length ? existing.map((e) => e.fieldId) : keys.map((k) => k.fieldId);
        const label = (id: string) => fields.find((f) => f.id === id)?.label.toLowerCase() ?? id;
        throw new HttpError(409, 'You have already submitted this form.', {
          code: 'duplicate',
          fields: Object.fromEntries(dupFields.map((id) => [id, `A response with this ${label(id)} was already submitted`])),
        });
      }

      await captureLead(submission, { orgId: form.orgId, fields }).catch((err) => req.log.error({ err, submissionId: submission.id }, 'lead capture failed'));

      // Persisted before responding, so a crash right after can't lose the event.
      await enqueueSubmissionEvent('submission.created', form, [submission]).catch((err) => req.log.error(err, 'webhook enqueue failed'));
      queueLeadEmail(
        JSON.parse(form.notifyEmails) as string[],
        buildLeadEmail({
          formName: form.name,
          fields,
          data,
          meta,
          website: originHost,
          dashboardUrl: `${config.dashboardUrl}/forms/${form.id}/submissions`,
        }),
        (err) => req.log.error({ err, formId: form.id }, 'lead email failed'),
      );
      return success();
    },
  );
};
