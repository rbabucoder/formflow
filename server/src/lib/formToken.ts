import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';

/**
 * Signed "form load" token, handed out with the form and required on submit.
 *  - A bot can't POST straight to the API without first loading the form (which enforces the origin check).
 *  - We know when the form was shown: submissions faster than a human can type are treated as bots.
 *  - Tokens expire, so harvested tokens can't be replayed forever.
 *  - A random part makes every token unique, so it also serves as the captcha challenge (captcha.ts).
 * Format: "<issuedAtMs>.<random>.<base64url HMAC-SHA256(formId.issuedAtMs.random)>"
 */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

function sign(formId: string, issuedAt: number, nonce: string): string {
  return createHmac('sha256', config.appSecret).update(`${formId}.${issuedAt}.${nonce}`).digest('base64url');
}

export function issueFormToken(formId: string, now = Date.now()): string {
  const nonce = randomBytes(9).toString('base64url');
  return `${now}.${nonce}.${sign(formId, now, nonce)}`;
}

export type TokenCheck = 'ok' | 'invalid' | 'expired' | 'too_fast';

export function verifyFormToken(
  formId: string,
  token: unknown,
  opts: { now?: number; minAgeMs?: number; maxAgeMs?: number } = {},
): TokenCheck {
  if (typeof token !== 'string' || token.length > 200) return 'invalid';
  const parts = token.split('.');
  if (parts.length !== 3) return 'invalid';
  const [tsRaw, nonce, sig] = parts as [string, string, string];
  const issuedAt = Number(tsRaw);
  if (!nonce || !sig || !Number.isSafeInteger(issuedAt)) return 'invalid';

  const expected = Buffer.from(sign(formId, issuedAt, nonce));
  const actual = Buffer.from(sig);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return 'invalid';

  const age = (opts.now ?? Date.now()) - issuedAt;
  if (age < -60_000 || age > (opts.maxAgeMs ?? MAX_AGE_MS)) return 'expired';
  if (age < (opts.minAgeMs ?? config.FORM_MIN_FILL_SECONDS * 1000)) return 'too_fast';
  return 'ok';
}
