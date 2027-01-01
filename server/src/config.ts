import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  PUBLIC_URL: z.url().default('http://localhost:4000'),
  ALLOW_LOCALHOST_ORIGINS: bool,
  TRUST_PROXY: bool,
  SESSION_TTL_DAYS: z.coerce.number().int().positive().max(90).default(7),
  /** Sign out after this many hours without activity. 0 = only the absolute SESSION_TTL_DAYS applies. */
  SESSION_IDLE_HOURS: z.coerce.number().int().min(0).max(24 * 30).default(72),
  /** Anyone can create a company from the sign-up page. Unset: on in development, off in production (companies are created by a platform admin). */
  ALLOW_SIGNUP: z.enum(['true', 'false']).optional(),
  /** Failed sign-ins in a row before the account is locked for LOGIN_LOCK_MINUTES. */
  LOGIN_MAX_ATTEMPTS: z.coerce.number().int().min(3).max(50).default(5),
  LOGIN_LOCK_MINUTES: z.coerce.number().int().min(1).max(24 * 60).default(15),
  INVITE_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  /** Activity log entries older than this are deleted. */
  AUDIT_LOG_DAYS: z.coerce.number().int().min(7).max(3650).default(365),
  /** How often verified domains are re-checked. 0 disables the background job. */
  REVERIFY_INTERVAL_MINUTES: z.coerce.number().int().min(0).default(360),
  /** Dev only: let webhooks/verification reach localhost & private IPs. Always off in production. */
  DEV_ALLOW_PRIVATE_FETCH: bool,
  /** Signs widget form tokens. Required in production (32+ chars); random per process otherwise. */
  APP_SECRET: z.string().min(32, 'APP_SECRET must be at least 32 characters').optional(),
  /** Reject submissions sent sooner than this after the form loaded (bots). */
  FORM_MIN_FILL_SECONDS: z.coerce.number().min(0).max(60).default(2),
  /** Invisible captcha difficulty (proof-of-work bits) for forms that have it on. Each +1 doubles the work; 0 turns it off. */
  CAPTCHA_BITS: z.coerce.number().int().min(0).max(24).default(17),
  /** e.g. smtps://user:pass@smtp.gmail.com:465. Unset: emails are printed to the console in development. */
  /** Webhook delivery logs older than this are deleted. */
  WEBHOOK_LOG_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default('FormFlow <no-reply@formflow.local>'),
  /** Where the dashboard is reachable (links in emails). Defaults to PUBLIC_URL, or the Vite dev server in development. */
  DASHBOARD_URL: z.url().optional(),
  /** Timezone for analytics days/weeks/months and follow-up "today". */
  APP_TIMEZONE: z
    .string()
    .default('Asia/Kolkata')
    .refine((tz) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, 'APP_TIMEZONE must be an IANA timezone, e.g. Asia/Kolkata'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:');
  for (const issue of parsed.error.issues) console.error(`  ${issue.path.join('.')}: ${issue.message}`);
  process.exit(1);
}

const isProd = parsed.data.NODE_ENV === 'production';

if (isProd && !parsed.data.APP_SECRET) {
  console.error('APP_SECRET is required in production (a random string of 32+ characters).');
  process.exit(1);
}

export const config = {
  ...parsed.data,
  isProd,
  allowSignup: parsed.data.ALLOW_SIGNUP ? parsed.data.ALLOW_SIGNUP === 'true' : !isProd,
  appSecret: parsed.data.APP_SECRET ?? randomBytes(32).toString('hex'),
  dashboardUrl: (parsed.data.DASHBOARD_URL ?? (isProd ? parsed.data.PUBLIC_URL : 'http://localhost:5173')).replace(/\/$/, ''),
  /** Server-side fetches (webhooks, site verification) may use plain http only outside production. */
  allowHttpFetch: !isProd,
  allowPrivateFetch: !isProd && parsed.data.DEV_ALLOW_PRIVATE_FETCH,
};

if (config.isProd && config.ALLOW_LOCALHOST_ORIGINS) {
  console.warn('WARNING: ALLOW_LOCALHOST_ORIGINS=true in production. Any localhost page can use your forms.');
}
