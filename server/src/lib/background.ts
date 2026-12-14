/**
 * Fire-and-forget work (webhooks, emails) that must never slow down or fail a submission.
 * In-process for the prototype. Production should use a durable queue (BullMQ, SQS, ...).
 */
const pending = new Set<Promise<unknown>>();

export function runInBackground(task: () => Promise<unknown>, onError?: (err: unknown) => void): void {
  const p: Promise<unknown> = task()
    .catch((err) => onError?.(err))
    .finally(() => pending.delete(p));
  pending.add(p);
}

/** Test helper: wait for in-flight background work. */
export function flushBackground(): Promise<unknown> {
  return Promise.allSettled([...pending]);
}
