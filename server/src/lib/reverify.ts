import type { Domain } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { METHOD_LABELS, runVerification, VERIFY_METHODS, type CheckResult, type VerifyMethod } from './domains.js';

/** A verified domain is revoked after this many consecutive failed checks (tolerates brief DNS/site outages). */
export const MAX_FAILED_CHECKS = 3;

/**
 * Runs verification for a domain and records the outcome.
 * - pending domain: becomes verified as soon as any method passes
 * - verified domain: a pass resets the failure counter; failures count up and revoke at MAX_FAILED_CHECKS
 */
export async function checkAndRecord(
  domain: Domain,
  methods: readonly VerifyMethod[] = VERIFY_METHODS,
): Promise<{ domain: Domain; results: CheckResult[] }> {
  const results = await runVerification(domain.hostname, domain.verifyToken, methods);
  const now = new Date();
  const passed = results.find((r) => r.ok);

  let data: Partial<Domain>;
  if (passed) {
    data = { verifiedAt: domain.verifiedAt ?? now, method: passed.method, lastCheckedAt: now, failedChecks: 0, lastError: null };
  } else {
    const summary = results.map((r) => `${METHOD_LABELS[r.method]}: ${r.detail}`).join(' | ');
    if (domain.verifiedAt) {
      const failed = domain.failedChecks + 1;
      data =
        failed >= MAX_FAILED_CHECKS
          ? { verifiedAt: null, failedChecks: failed, lastCheckedAt: now, lastError: `Verification revoked after ${failed} failed checks. ${summary}` }
          : { failedChecks: failed, lastCheckedAt: now, lastError: summary };
    } else {
      data = { lastCheckedAt: now, lastError: summary };
    }
  }
  const updated = await prisma.domain.update({ where: { id: domain.id }, data });
  return { domain: updated, results };
}

/** Re-checks verified domains whose last check is older than the interval. Returns how many were checked. */
export async function reverifyDueDomains(now = new Date(), batchSize = 50): Promise<number> {
  const cutoff = new Date(now.getTime() - config.REVERIFY_INTERVAL_MINUTES * 60_000);
  const due = await prisma.domain.findMany({
    where: { verifiedAt: { not: null }, OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: cutoff } }] },
    orderBy: { lastCheckedAt: 'asc' },
    take: batchSize,
  });
  for (const d of due) await checkAndRecord(d);
  return due.length;
}

export function startReverifyJob(log: FastifyBaseLogger): () => void {
  if (config.REVERIFY_INTERVAL_MINUTES === 0) return () => undefined;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const n = await reverifyDueDomains();
      if (n) log.info({ checked: n }, 'domain re-verification run');
    } catch (err) {
      log.error(err, 'domain re-verification failed');
    } finally {
      running = false;
    }
  };
  // Poll often, but each domain is only re-checked once per interval.
  const timer = setInterval(tick, Math.min(config.REVERIFY_INTERVAL_MINUTES, 15) * 60_000);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}
