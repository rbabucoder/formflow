import { promises as dns } from 'node:dns';
import { isIP } from 'node:net';
import { config } from '../config.js';
import { getFollowingRedirects, RedirectRejected } from './safeFetch.js';

export const VERIFY_RECORD_PREFIX = '_formflow-verify';
export const VERIFY_VALUE_PREFIX = 'formflow-verify=';
export const META_NAME = 'formflow-site-verification';
export const FILE_PATH = '/.well-known/formflow-verify.txt';

export const VERIFY_METHODS = ['dns', 'meta', 'file'] as const;
export type VerifyMethod = (typeof VERIFY_METHODS)[number];
export const METHOD_LABELS: Record<VerifyMethod, string> = { dns: 'DNS TXT', meta: 'Meta tag', file: 'HTML file' };

const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Swappable for tests. */
export const resolver = {
  resolveTxt: (name: string): Promise<string[][]> => dns.resolveTxt(name),
};

/**
 * Accepts things users paste ("https://www.Example.com/contact", "example.com:8080")
 * and returns a bare, lowercase, punycoded hostname, or null if it is not a public domain.
 */
export function normalizeHostname(input: string): string | null {
  const raw = input.trim().toLowerCase();
  if (!raw || raw.length > 300) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(raw) ? raw : `http://${raw}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/\.$/, '');
  if (!host || isIP(host) || LOCAL_HOSTS.has(host) || !HOST_RE.test(host)) return null;
  return host;
}

export function verificationInstructions(hostname: string, token: string) {
  return {
    dns: { type: 'TXT' as const, name: `${VERIFY_RECORD_PREFIX}.${hostname}`, value: `${VERIFY_VALUE_PREFIX}${token}` },
    meta: { tag: `<meta name="${META_NAME}" content="${token}" />`, url: `https://${hostname}/` },
    file: { url: `https://${hostname}${FILE_PATH}`, path: FILE_PATH, content: `${VERIFY_VALUE_PREFIX}${token}` },
  };
}

export interface CheckResult {
  method: VerifyMethod;
  ok: boolean;
  detail: string;
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]);
}

async function checkDns(hostname: string, token: string): Promise<CheckResult> {
  const { name, value } = verificationInstructions(hostname, token).dns;
  try {
    const records = await withTimeout(resolver.resolveTxt(name), 5000, 'DNS lookup timed out');
    const values = records.map((chunks) => chunks.join('').trim());
    if (values.includes(value)) return { method: 'dns', ok: true, detail: 'TXT record found' };
    return {
      method: 'dns',
      ok: false,
      detail: values.length ? `Found ${values.length} TXT record(s) at ${name}, but none has the right value` : `No TXT record at ${name}`,
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const detail = code === 'ENOTFOUND' || code === 'ENODATA' ? `No TXT record at ${name}` : (err as Error).message;
    return { method: 'dns', ok: false, detail };
  }
}

/** Fetch a page on the domain; redirects are allowed only between example.com and www.example.com. */
async function fetchFromSite(hostname: string, path: string, maxBytes: number) {
  const sameSite = (u: URL) => {
    const h = u.hostname.toLowerCase();
    return h === hostname || h === `www.${hostname}` || `www.${h}` === hostname;
  };
  const schemes = config.allowHttpFetch ? ['https', 'http'] : ['https'];
  let lastError: unknown;
  for (const scheme of schemes) {
    try {
      return await getFollowingRedirects(`${scheme}://${hostname}${path}`, {
        allowUrl: (u) => sameSite(u) && (u.protocol === 'https:' || (config.allowHttpFetch && u.protocol === 'http:')),
        allowHttp: config.allowHttpFetch,
        allowPrivate: config.allowPrivateFetch,
        timeoutMs: 8000,
        maxBytes,
      });
    } catch (err) {
      // Only fall back to http when https couldn't connect; a security rejection is final.
      if (err instanceof RedirectRejected) throw err;
      lastError = err;
    }
  }
  throw lastError;
}

/** Pulls `content` out of <meta name="formflow-site-verification" content="..."> tags, any attribute order or quoting. */
export function extractMetaContents(html: string, name = META_NAME): string[] {
  const out: string[] = [];
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs: Record<string, string> = {};
    for (const m of tag.matchAll(/([a-zA-Z_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      attrs[m[1]!.toLowerCase()] = (m[2] ?? m[3] ?? m[4] ?? '').trim();
    }
    if (attrs.name?.toLowerCase() === name && attrs.content) out.push(attrs.content);
  }
  return out;
}

async function checkMeta(hostname: string, token: string): Promise<CheckResult> {
  try {
    const res = await fetchFromSite(hostname, '/', 512 * 1024);
    if (res.status !== 200) return { method: 'meta', ok: false, detail: `Homepage returned HTTP ${res.status}` };
    const contents = extractMetaContents(res.body);
    if (contents.includes(token)) return { method: 'meta', ok: true, detail: 'Meta tag found on homepage' };
    return {
      method: 'meta',
      ok: false,
      detail: contents.length ? 'Meta tag found, but the token does not match' : 'Meta tag not found on the homepage',
    };
  } catch (err) {
    return { method: 'meta', ok: false, detail: `Could not load homepage: ${(err as Error).message}` };
  }
}

async function checkFile(hostname: string, token: string): Promise<CheckResult> {
  const expected = verificationInstructions(hostname, token).file.content;
  try {
    const res = await fetchFromSite(hostname, FILE_PATH, 4096);
    if (res.status !== 200) return { method: 'file', ok: false, detail: `${FILE_PATH} returned HTTP ${res.status}` };
    if (res.body.trim() === expected) return { method: 'file', ok: true, detail: 'Verification file found' };
    return { method: 'file', ok: false, detail: `${FILE_PATH} exists, but its content does not match` };
  } catch (err) {
    return { method: 'file', ok: false, detail: `Could not load ${FILE_PATH}: ${(err as Error).message}` };
  }
}

const CHECKS: Record<VerifyMethod, (h: string, t: string) => Promise<CheckResult>> = { dns: checkDns, meta: checkMeta, file: checkFile };

/** Runs the requested methods in parallel. Never throws. */
export function runVerification(hostname: string, token: string, methods: readonly VerifyMethod[] = VERIFY_METHODS): Promise<CheckResult[]> {
  return Promise.all(methods.map((m) => CHECKS[m](hostname, token)));
}

export interface AllowedDomain {
  hostname: string;
  includeSubdomains: boolean;
}

export interface OriginCheck {
  allowed: boolean;
  host: string | null;
}

export function checkOrigin(
  origin: string | null | undefined,
  domains: AllowedDomain[],
  opts: { allowLocalhost: boolean; requireHttps: boolean },
): OriginCheck {
  if (!origin) return { allowed: false, host: null };
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return { allowed: false, host: null };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { allowed: false, host: null };
  const host = url.hostname.toLowerCase();
  if (opts.allowLocalhost && LOCAL_HOSTS.has(host)) return { allowed: true, host };
  if (opts.requireHttps && url.protocol !== 'https:') return { allowed: false, host };
  const allowed = domains.some((d) => host === d.hostname || (d.includeSubdomains && host.endsWith(`.${d.hostname}`)));
  return { allowed, host };
}
