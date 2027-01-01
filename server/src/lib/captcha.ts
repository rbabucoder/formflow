import { createHash } from 'node:crypto';
import { config } from '../config.js';

/**
 * Invisible captcha (proof of work), no third-party service and nothing for the visitor to click.
 *
 * The form token (formToken.ts) is the challenge. While the visitor fills the form, the widget searches
 * for a number n such that SHA-256("<token>:<n>") starts with CAPTCHA_BITS zero bits. That takes a browser
 * a fraction of a second once, but makes every fake submission cost real CPU for a bot sending thousands.
 * Checking an answer is a single hash. Each solved token is accepted once (see markTokenUsed).
 * The answer arrives in the submission's "_pow" field (POW_KEY in fields.ts).
 */

/** checkbox: the widget shows an "I'm not a robot" tick box (custom text); invisible: nothing to click. */
export const CAPTCHA_STYLES = ['checkbox', 'invisible'] as const;

/** Bits of work required right now; 0 switches the check off everywhere. */
export const captchaBits = () => config.CAPTCHA_BITS;

export function checkPow(token: string, answer: unknown, bits = captchaBits()): boolean {
  if (bits <= 0) return true;
  const n = typeof answer === 'number' ? String(answer) : answer;
  if (typeof n !== 'string' || !/^\d{1,12}$/.test(n)) return false;
  const first = createHash('sha256').update(`${token}:${n}`).digest().readUInt32BE(0);
  return first >>> (32 - bits) === 0;
}

/**
 * Tokens that already produced a submission. In memory: this app runs as one process, and tokens
 * expire after a day anyway. After a restart a token could be used once more, which is acceptable.
 */
const used = new Map<string, number>();
const MAX_TRACKED = 200_000;
const TTL_MS = 25 * 60 * 60 * 1000;
let lastPrune = 0;

export function isTokenUsed(token: string): boolean {
  const exp = used.get(token);
  return exp !== undefined && exp > Date.now();
}

export function markTokenUsed(token: string, now = Date.now()): void {
  used.set(token, now + TTL_MS);
  if (now - lastPrune > 60_000) {
    lastPrune = now;
    for (const [k, exp] of used) if (exp <= now) used.delete(k);
  }
  // Map keeps insertion order, so the oldest entries go first.
  while (used.size > MAX_TRACKED) used.delete(used.keys().next().value!);
}

/** Gives a token back after a submission that was refused for a fixable reason (validation, duplicate). */
export function releaseToken(token: string): void {
  used.delete(token);
}
