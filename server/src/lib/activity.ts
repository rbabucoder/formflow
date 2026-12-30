import type { FastifyReply, FastifyRequest } from 'fastify';
import { audit } from '../auth.js';

/**
 * Activity-log safety net, run after every API response.
 *
 * Routes write their own, detailed entries with audit(). This hook adds what they don't:
 * - reads of lead data (who looked at which responses) and of the platform admin area,
 *   at most once per person and page every READ_THROTTLE_MS so filtering doesn't flood the log;
 * - requests refused for lack of permission (403);
 * - any other change made by a signed-in user that no route recorded, so nothing goes unlogged.
 */

const READ_THROTTLE_MS = 10 * 60 * 1000;
const lastRead = new Map<string, number>();

/** Route patterns whose responses contain lead data. */
const LEAD_READS = new Set([
  '/api/responses/query',
  '/api/forms/:id/submissions',
  '/api/webhooks/deliveries/:id',
  '/api/leads',
  '/api/leads/',
  '/api/leads/:id',
  '/api/contacts',
  '/api/contacts/',
  '/api/contacts/:id',
]);

function throttled(key: string): boolean {
  const now = Date.now();
  const last = lastRead.get(key);
  if (last && now - last < READ_THROTTLE_MS) return true;
  lastRead.set(key, now);
  if (lastRead.size > 10_000) {
    for (const [k, t] of lastRead) if (now - t >= READ_THROTTLE_MS) lastRead.delete(k);
  }
  return false;
}

export async function activityHook(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (req.audited || !req.url.startsWith('/api/') || req.url.startsWith('/api/public/')) return;
  const user = req.auth?.user;
  if (!user) return; // signed-out requests are recorded by the auth routes themselves

  const route = req.routeOptions.url ?? '';
  const path = req.url.split('?')[0]!.slice(0, 200);
  const status = reply.statusCode;
  const mutating = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
  const admin = route.startsWith('/api/admin');
  const orgId = admin ? null : (req.auth?.org?.id ?? null);

  if (status === 403) {
    await audit(req, 'access.denied', { orgId, meta: { method: req.method, path } });
    return;
  }
  if (status >= 400) return;

  if (LEAD_READS.has(route)) {
    const params = (req.params ?? {}) as Record<string, string>;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const formId = params.id && route.startsWith('/api/forms') ? params.id : typeof body.formId === 'string' ? body.formId : undefined;
    const what =
      route === '/api/webhooks/deliveries/:id' ? 'delivery' : route === '/api/leads/:id' ? 'lead' : route.startsWith('/api/contacts') ? 'customers' : 'list';
    if (throttled(`${user.id}|${orgId}|leads|${what}|${formId ?? params.id ?? 'all'}`)) return;
    await audit(req, 'responses.viewed', { orgId, targetType: formId ? 'form' : undefined, targetId: formId, meta: { path, view: what } });
    return;
  }

  if (admin && !mutating) {
    if (throttled(`${user.id}|admin|${route}|${path}`)) return;
    await audit(req, 'admin.viewed', { orgId: null, meta: { path } });
    return;
  }

  if (mutating) await audit(req, 'request.other', { orgId, meta: { method: req.method, path, status } });
}
