import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError } from 'fastify';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { config } from './config.js';
import { prisma, tuneDatabase } from './db.js';
import { HttpError } from './lib/errors.js';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { companyRoutes } from './routes/company.js';
import { adminDomainRoutes, domainRoutes } from './routes/domains.js';
import { formRoutes } from './routes/forms.js';
import { publicRoutes } from './routes/public.js';
import { responseRoutes } from './routes/responses.js';
import { webhookRoutes } from './routes/webhooks.js';
import { contactRoutes, followUpRoutes, leadRoutes } from './routes/leads.js';
import { analyticsRoutes, reportRoutes } from './routes/analytics.js';
import { backfillLeads } from './lib/crm.js';
import { flushStats, startStatsFlusher } from './lib/stats.js';
import { activityHook } from './lib/activity.js';
import { backfillSubmissionSources, migrateLegacyWebhooks } from './lib/backfill.js';

// Paths resolve the same from src/ (tsx) and dist/ (compiled).
const WIDGET_PATH = fileURLToPath(new URL('../public/widget.js', import.meta.url));
const WEB_DIST = fileURLToPath(new URL('../../web/dist', import.meta.url));

export async function buildApp() {
  const app = Fastify({
    logger: config.NODE_ENV === 'test' ? false : { level: 'info' },
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 256 * 1024,
  });

  await tuneDatabase();
  const stopStats = startStatsFlusher();

  app.decorateRequest('user', null);
  app.decorateRequest('auth', null);
  app.decorateRequest('audited', false);
  app.addHook('onResponse', activityHook);

  await app.register(helmet);
  await app.register(cookie);
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });

  // CSRF defence in depth (the session cookie is already SameSite=Lax): dashboard API calls that change
  // something must come from the dashboard's own origin. The widget API (/api/public) is cross-origin by design.
  const trustedOrigins = new Set([new URL(config.PUBLIC_URL).origin, new URL(config.dashboardUrl).origin]);
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    if (!req.url.startsWith('/api/') || req.url.startsWith('/api/public/')) return;
    const origin = req.headers.origin;
    if (!origin) return; // non-browser clients; browsers always send Origin on cross-site POSTs
    const local = !config.isProd && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    if (!trustedOrigins.has(origin) && !local) return reply.status(403).send({ error: 'Cross-site request blocked' });
  });

  app.setErrorHandler((error: FastifyError, req, reply) => {
    if (error instanceof ZodError) {
      return reply.status(400).send({
        error: 'Validation failed',
        issues: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    if (error instanceof HttpError) {
      return reply.status(error.statusCode).send({ error: error.message, ...(error.details ? { details: error.details } : {}) });
    }
    // Fastify's own client errors: bad JSON, body too large, rate limited, unsupported media type...
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.status(error.statusCode).send({ error: error.message });
    }
    req.log.error(error);
    return reply.status(500).send({ error: 'Something went wrong on our side. Please try again.' });
  });

  await app.register(authRoutes, { prefix: '/api/auth' });
  await app.register(companyRoutes, { prefix: '/api/company' });
  await app.register(adminRoutes, { prefix: '/api/admin' });
  await app.register(formRoutes, { prefix: '/api/forms' });
  await app.register(domainRoutes, { prefix: '/api/domains' });
  await app.register(adminDomainRoutes, { prefix: '/api/admin/companies/:companyId/domains' });
  await app.register(publicRoutes, { prefix: '/api/public' });
  await app.register(responseRoutes, { prefix: '/api/responses' });
  await app.register(webhookRoutes, { prefix: '/api/webhooks' });
  await app.register(leadRoutes, { prefix: '/api/leads' });
  await app.register(followUpRoutes, { prefix: '/api/follow-ups' });
  await app.register(contactRoutes, { prefix: '/api/contacts' });
  await app.register(analyticsRoutes, { prefix: '/api/analytics' });
  await app.register(reportRoutes, { prefix: '/api/reports' });

  app.get('/api/health', async () => ({ ok: true }));

  // Production reads the widget once. In development it is re-read on every request, because
  // `tsx watch` restarts only for .ts changes and edits to widget.js would otherwise not show up.
  const widgetSource = readFileSync(WIDGET_PATH, 'utf8');
  app.get('/widget.js', async (_req, reply) => {
    return reply
      .header('Content-Type', 'application/javascript; charset=utf-8')
      .header('Cache-Control', config.isProd ? 'public, max-age=300' : 'no-cache')
      .header('Cross-Origin-Resource-Policy', 'cross-origin')
      .send(config.isProd ? widgetSource : readFileSync(WIDGET_PATH, 'utf8'));
  });

  // In production the server also serves the built dashboard (web/dist) as a single-page app.
  const hasWeb = existsSync(WEB_DIST);
  if (hasWeb) await app.register(fastifyStatic, { root: WEB_DIST, wildcard: false });

  app.setNotFoundHandler(async (req, reply) => {
    if (hasWeb && req.method === 'GET' && !req.url.startsWith('/api/') && req.headers.accept?.includes('text/html')) {
      return reply.type('text/html').sendFile('index.html');
    }
    return reply.status(404).send({ error: 'Not found' });
  });

  app.addHook('onClose', async () => {
    await stopStats();
    await prisma.$disconnect();
  });

  // Fill denormalized source columns for rows saved before they existed (no-op once done).
  const migrated = await migrateLegacyWebhooks();
  if (migrated) app.log.info(`Moved ${migrated} legacy form webhooks to the new webhooks table`);
  const filled = await backfillSubmissionSources();
  if (filled) app.log.info(`Backfilled source for ${filled} submissions`);
  const leads = await backfillLeads();
  if (leads) app.log.info(`Captured ${leads} existing submissions as CRM leads`);

  return app;
}
