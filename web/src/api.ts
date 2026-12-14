import type {
  CheckResult,
  Domain,
  Facets,
  Form,
  FormInput,
  Page,
  PatternOption,
  ResponsesQuery,
  ResponsesResult,
  Submission,
  User,
  VerifyMethod,
  DeliveryDetail,
  DeliveryPage,
  Webhook,
  WebhookDelivery,
  WebhookInput,
} from './types';

const enc = encodeURIComponent;

/** Where the widget script is served from (shown in embed codes). */
export const API_PUBLIC_URL: string =
  (import.meta.env.VITE_API_PUBLIC_URL as string | undefined) ||
  (import.meta.env.DEV ? 'http://localhost:4000' : window.location.origin);

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly body: unknown,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('Cannot reach the server. Is the API running?', 0, null);
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok) throw new ApiError(data?.error ?? `Request failed (${res.status})`, res.status, data);
  return data as T;
}

/** Human-readable message for any error thrown by the API layer. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    const issues = (err.body as { issues?: { path: string; message: string }[] } | null)?.issues;
    if (issues?.length) {
      return issues
        .slice(0, 4)
        .map((i) => (i.path ? `${prettyPath(i.path)}: ${i.message}` : i.message))
        .join(' · ');
    }
    return err.message;
  }
  return 'Something went wrong. Please try again.';
}

function prettyPath(path: string): string {
  const m = /^fields\.(\d+)\.?(.*)$/.exec(path);
  return m ? `Field ${Number(m[1]) + 1}${m[2] ? ` (${m[2]})` : ''}` : path;
}

export const api = {
  me: () => request<{ user: User }>('GET', '/auth/me'),
  login: (body: { email: string; password: string }) => request<{ user: User }>('POST', '/auth/login', body),
  register: (body: { name: string; email: string; password: string }) =>
    request<{ user: User }>('POST', '/auth/register', body),
  logout: () => request<void>('POST', '/auth/logout'),

  formMeta: () => request<{ patterns: PatternOption[] }>('GET', '/forms/meta'),
  listForms: () => request<{ forms: Form[] }>('GET', '/forms'),
  createForm: () => request<{ form: Form }>('POST', '/forms', {}),
  getForm: (id: string) => request<{ form: Form }>('GET', `/forms/${enc(id)}`),
  updateForm: (id: string, body: FormInput) => request<{ form: Form }>('PUT', `/forms/${enc(id)}`, body),
  duplicateForm: (id: string) => request<{ form: Form }>('POST', `/forms/${enc(id)}/duplicate`),
  deleteForm: (id: string) => request<void>('DELETE', `/forms/${enc(id)}`),

  listSubmissions: (id: string, page: number, q = '') =>
    request<Page<Submission>>('GET', `/forms/${enc(id)}/submissions?page=${page}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
  deleteSubmission: (id: string, sid: string) => request<void>('DELETE', `/forms/${enc(id)}/submissions/${enc(sid)}`),
  submissionsCsvUrl: (id: string) => `/api/forms/${enc(id)}/submissions.csv`,

  queryResponses: (q: ResponsesQuery) => request<ResponsesResult>('POST', '/responses/query', q),
  responseFacets: (formId?: string) => request<Facets>('GET', `/responses/facets${formId ? `?formId=${enc(formId)}` : ''}`),
  resendResponsesWebhook: (ids: string[]) => request<{ queued: number; responses: number }>('POST', '/responses/resend-webhook', { ids }),
  bulkDeleteResponses: (ids: string[]) => request<{ deleted: number }>('POST', '/responses/bulk-delete', { ids }),
  exportResponses: (body: { query: ResponsesQuery; format: 'csv' | 'json'; columns?: string[]; ids?: string[] }) => downloadExport(body),

  listWebhooks: (formId?: string) => request<{ webhooks: Webhook[] }>('GET', `/webhooks${formId ? `?formId=${enc(formId)}` : ''}`),
  createWebhook: (formId: string, body: WebhookInput) => request<{ webhook: Webhook }>('POST', '/webhooks', { formId, ...body }),
  updateWebhook: (id: string, body: WebhookInput) => request<{ webhook: Webhook }>('PUT', `/webhooks/${enc(id)}`, body),
  deleteWebhook: (id: string) => request<void>('DELETE', `/webhooks/${enc(id)}`),
  rotateWebhookSecret: (id: string) => request<{ webhook: Webhook }>('POST', `/webhooks/${enc(id)}/rotate-secret`),
  testWebhook: (id: string) => request<{ delivery: DeliveryDetail }>('POST', `/webhooks/${enc(id)}/test`),
  listDeliveries: (params: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]));
    return request<DeliveryPage>('GET', `/webhooks/deliveries?${qs}`);
  },
  getDelivery: (id: string) => request<{ delivery: DeliveryDetail }>('GET', `/webhooks/deliveries/${enc(id)}`),
  redeliver: (id: string) => request<{ delivery: WebhookDelivery }>('POST', `/webhooks/deliveries/${enc(id)}/redeliver`),
  retryFailed: (scope: { formId?: string; webhookId?: string }) => request<{ queued: number }>('POST', '/webhooks/deliveries/retry-failed', scope),

  listDomains: () => request<{ domains: Domain[] }>('GET', '/domains'),
  addDomain: (hostname: string, includeSubdomains: boolean) =>
    request<{ domain: Domain }>('POST', '/domains', { hostname, includeSubdomains }),
  updateDomain: (id: string, body: { includeSubdomains: boolean }) => request<{ domain: Domain }>('PATCH', `/domains/${enc(id)}`, body),
  verifyDomain: (id: string, method?: VerifyMethod) =>
    request<{ domain: Domain; checks: CheckResult[] }>('POST', `/domains/${enc(id)}/verify`, method ? { method } : {}),
  deleteDomain: (id: string) => request<void>('DELETE', `/domains/${enc(id)}`),
};

/** POSTs an export request and saves the returned file via a temporary object URL. */
async function downloadExport(body: unknown): Promise<{ count: number; truncated: boolean }> {
  let res: Response;
  try {
    res = await fetch('/api/responses/export', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Cannot reach the server. Is the API running?', 0, null);
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(data?.error ?? `Export failed (${res.status})`, res.status, data);
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'responses';
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { count: Number(res.headers.get('X-Export-Count') ?? 0), truncated: res.headers.get('X-Export-Truncated') === 'true' };
}

/** Per-method results attached to a failed verification (HTTP 422). */
export function verificationChecks(err: unknown): CheckResult[] | null {
  if (!(err instanceof ApiError)) return null;
  return (err.body as { details?: { checks?: CheckResult[] } } | null)?.details?.checks ?? null;
}
