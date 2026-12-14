/**
 * Outbound HTTP for user-supplied URLs (webhooks, site verification) with SSRF protection:
 *  - only http(s), no credentials in the URL
 *  - every resolved IP must be public (blocks localhost, 10/8, 192.168/16, 169.254 cloud metadata, ...)
 *  - the IP is checked inside the socket's DNS lookup, so DNS-rebinding can't swap in a private IP later
 *  - hard timeout and response size cap; redirects are never followed implicitly
 */
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

export class FetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FetchError';
  }
}

/** A response was received but pointed somewhere we refuse to go. Callers must not retry another way. */
export class RedirectRejected extends FetchError {}

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

export function isPublicIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !blocked.check(ip, 'ipv4');
  if (family === 6) {
    const lower = ip.toLowerCase();
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
    if (mapped) return isPublicIp(mapped[1]!);
    return !blocked.check(lower, 'ipv6');
  }
  return false;
}

function guardedLookup(allowPrivate: boolean): LookupFunction {
  const fn = (hostname: string, options: { all?: boolean; family?: number }, callback: (...args: unknown[]) => void) => {
    dnsLookup(hostname, { family: options.family ?? 0, all: true }, (err, addresses: LookupAddress[]) => {
      if (err) return callback(err);
      if (!addresses.length) return callback(new FetchError(`${hostname} has no IP address`));
      if (!allowPrivate) {
        const bad = addresses.find((a) => !isPublicIp(a.address));
        if (bad) return callback(new FetchError(`${hostname} points to a private/internal address, which is not allowed`));
      }
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0]!.address, addresses[0]!.family);
    });
  };
  return fn as unknown as LookupFunction;
}

function friendly(err: NodeJS.ErrnoException): string {
  switch (err.code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return 'Domain could not be resolved (DNS)';
    case 'ECONNREFUSED':
      return 'Connection refused';
    case 'ECONNRESET':
      return 'Connection was reset';
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return 'Host unreachable';
    default:
      if (err.code?.startsWith('ERR_TLS') || /certificate/i.test(err.message)) return `TLS/SSL certificate problem: ${err.message}`;
      return err.message || 'Request failed';
  }
}

export interface SafeRequest {
  url: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
  allowHttp?: boolean;
  allowPrivate?: boolean;
}

export interface SafeResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  url: string;
}

/** Synchronous checks that don't need the network. Throws FetchError. */
export function assertSafeUrl(raw: string, opts: { allowHttp?: boolean; allowPrivate?: boolean } = {}): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchError('Invalid URL');
  }
  if (url.protocol !== 'https:' && !(opts.allowHttp && url.protocol === 'http:')) {
    throw new FetchError(url.protocol === 'http:' ? 'Only https:// URLs are allowed' : 'Only http(s) URLs are allowed');
  }
  if (url.username || url.password) throw new FetchError('URLs must not contain a username or password');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!opts.allowPrivate) {
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
      throw new FetchError('Local/internal hostnames are not allowed');
    }
    if (isIP(host) && !isPublicIp(host)) throw new FetchError('Private/internal IP addresses are not allowed');
  }
  return url;
}

export async function safeRequest(req: SafeRequest): Promise<SafeResponse> {
  const url = assertSafeUrl(req.url, req); // async function: a throw here becomes a rejected promise
  const maxBytes = req.maxBytes ?? 256 * 1024;
  const lib = url.protocol === 'https:' ? https : http;
  const headers: Record<string, string> = { 'User-Agent': 'FormFlow/1.0', ...req.headers };
  if (req.body !== undefined) headers['Content-Length'] = String(Buffer.byteLength(req.body));

  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => {
      if (!settled) {
        settled = true;
        fn();
      }
    };

    const request = lib.request(
      url,
      {
        method: req.method ?? 'GET',
        headers,
        timeout: req.timeoutMs ?? 8000,
        lookup: guardedLookup(req.allowPrivate ?? false),
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const finish = () =>
          done(() => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8'), url: url.href }));
        res.on('data', (chunk: Buffer) => {
          if (size >= maxBytes) return;
          const room = maxBytes - size;
          chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
          size += Math.min(chunk.length, room);
          if (size >= maxBytes) {
            finish();
            res.destroy();
          }
        });
        res.on('end', finish);
        res.on('close', finish);
        res.on('error', (e) => done(() => reject(new FetchError(friendly(e)))));
      },
    );
    request.on('timeout', () => request.destroy(new FetchError('Request timed out')));
    request.on('error', (e: NodeJS.ErrnoException) => done(() => reject(e instanceof FetchError ? e : new FetchError(friendly(e)))));
    if (req.body !== undefined) request.write(req.body);
    request.end();
  });
}

/** Swappable in tests. */
export const fetcher = { request: safeRequest };

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

/**
 * GET with up to `max` redirects; each hop is re-validated by `allowUrl` and goes through the same SSRF guard.
 */
export async function getFollowingRedirects(
  start: string,
  opts: Omit<SafeRequest, 'url' | 'method' | 'body'> & { max?: number; allowUrl: (u: URL) => boolean },
): Promise<SafeResponse> {
  let current = start;
  for (let hop = 0; hop <= (opts.max ?? 3); hop++) {
    const res = await fetcher.request({ ...opts, url: current, method: 'GET' });
    const location = res.headers.location;
    if (!REDIRECT_CODES.has(res.status) || !location) return res;
    const next = new URL(location, current);
    if (!opts.allowUrl(next)) throw new RedirectRejected(`Redirected to ${next.host}, which is a different site. Redirects to other sites are not followed.`);
    current = next.href;
  }
  throw new FetchError('Too many redirects');
}
