import type {
  AnalyticsOverview,
  Customer,
  CustomerDetail,
  FollowUp,
  FollowUpItem,
  FormPerformance,
  LeadActivity,
  LeadDetail,
  LeadList,
  LeadQuery,
  LeadStatus,
  PersonRef,
  RangeParams,
  ReportData,
  ReportType,
  CompanyRef,
  AdminCompany,
  AdminCompanyDetail,
  AdminStats,
  AdminUser,
  AuditCategorySummary,
  AuditEntry,
  AuditFilters,
  AuthConfig,
  CompanyInfo,
  Invite,
  InvitePreview,
  Me,
  Member,
  Paged,
  Permission,
  Role,
  SessionInfo,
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
  VerifyMethod,
  DeliveryDetail,
  DeliveryPage,
  Webhook,
  WebhookDelivery,
  WebhookInput,
} from './types';

const enc = encodeURIComponent;

/** Query string from the defined, non-empty params. */
const qs = (params: Record<string, string | number | undefined>) =>
  new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)])).toString();

/** Where the widget script is served from (shown in embed codes). */
export const API_PUBLIC_URL: string =
  (import.meta.env.VITE_API_PUBLIC_URL as string | undefined) ||
  (import.meta.env.DEV ? 'http://localhost:4000' : window.location.origin);

/** Fired when an API call finds the session gone, so the app can send the user back to sign in. */
export const SESSION_EXPIRED_EVENT = 'formflow:session-expired';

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
  if (!res.ok) {
    // Sign-in and invite endpoints answer 401 for wrong passwords; everything else means the session ended.
    if (res.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
    throw new ApiError(data?.error ?? `Request failed (${res.status})`, res.status, data);
  }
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
  // ---- Auth & own account ----
  authConfig: () => request<AuthConfig>('GET', '/auth/config'),
  me: () => request<Me>('GET', '/auth/me'),
  login: (body: { email: string; password: string }) => request<{ ok: true }>('POST', '/auth/login', body),
  register: (body: { name: string; email: string; password: string; company: string }) => request<{ ok: true }>('POST', '/auth/register', body),
  logout: () => request<void>('POST', '/auth/logout'),
  switchCompany: (orgId: string) => request<Me>('POST', '/auth/switch-company', { orgId }),
  forgotPassword: (email: string) => request<{ ok: true; message: string }>('POST', '/auth/forgot-password', { email }),
  resetPassword: (token: string, password: string) => request<{ ok: true }>('POST', '/auth/reset-password', { token, password }),
  verifyEmail: (token: string) => request<{ ok: true }>('POST', '/auth/verify-email', { token }),
  resendVerification: () => request<{ ok: true; alreadyVerified?: boolean }>('POST', '/auth/resend-verification'),
  updateProfile: (name: string) => request<Me>('PATCH', '/auth/profile', { name }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: true; signedOut: number }>('POST', '/auth/change-password', { currentPassword, newPassword }),
  listSessions: () => request<{ items: SessionInfo[] }>('GET', '/auth/sessions'),
  revokeSession: (id: string) => request<void>('DELETE', `/auth/sessions/${enc(id)}`),
  revokeOtherSessions: () => request<{ signedOut: number }>('POST', '/auth/sessions/revoke-others'),
  getInvite: (token: string) => request<InvitePreview>('GET', `/auth/invites/${enc(token)}`),
  acceptInvite: (token: string, body: { name?: string; password?: string } = {}) =>
    request<{ ok: true; company: string }>('POST', `/auth/invites/${enc(token)}/accept`, body),

  // ---- Company: team, roles, invites, activity ----
  company: () => request<CompanyInfo>('GET', '/company'),
  renameCompany: (name: string) => request<CompanyInfo>('PATCH', '/company', { name }),
  leaveCompany: () => request<{ ok: true }>('POST', '/company/leave'),
  listMembers: () => request<{ items: Member[] }>('GET', '/company/members'),
  changeMemberRole: (id: string, roleId: string) => request<{ ok: true }>('PATCH', `/company/members/${enc(id)}`, { roleId }),
  removeMember: (id: string) => request<void>('DELETE', `/company/members/${enc(id)}`),
  listInvites: () => request<{ items: Invite[] }>('GET', '/company/invites'),
  invite: (email: string, roleId: string) => request<Invite>('POST', '/company/invites', { email, roleId }),
  resendInvite: (id: string) => request<Invite>('POST', `/company/invites/${enc(id)}/resend`),
  cancelInvite: (id: string) => request<void>('DELETE', `/company/invites/${enc(id)}`),
  listRoles: () => request<{ items: Role[] }>('GET', '/company/roles'),
  createRole: (body: { name: string; description: string; permissions: Permission[] }) => request<Role>('POST', '/company/roles', body),
  updateRole: (id: string, body: { name: string; description: string; permissions: Permission[] }) => request<Role>('PUT', `/company/roles/${enc(id)}`, body),
  deleteRole: (id: string) => request<void>('DELETE', `/company/roles/${enc(id)}`),

  // ---- Platform admin ----
  adminStats: () => request<AdminStats>('GET', '/admin/stats'),
  adminCompanies: (params: { q?: string; status?: string; page?: number; pageSize?: number }) => request<Paged<AdminCompany>>('GET', `/admin/companies?${qs(params)}`),
  adminCompany: (id: string) => request<AdminCompanyDetail>('GET', `/admin/companies/${enc(id)}`),
  adminCreateCompany: (name: string, ownerEmail: string) =>
    request<CompanyRef & { invite: Invite }>('POST', '/admin/companies', { name, ownerEmail }),
  adminUpdateCompany: (id: string, body: { name?: string; status?: 'active' | 'suspended' }) => request<CompanyRef>('PATCH', `/admin/companies/${enc(id)}`, body),
  adminDeleteCompany: (id: string, confirm: string) => request<void>('DELETE', `/admin/companies/${enc(id)}`, { confirm }),
  adminInviteOwner: (id: string, email: string) => request<Invite>('POST', `/admin/companies/${enc(id)}/invite-owner`, { email }),
  adminUsers: (params: { q?: string; status?: string; page?: number }) => request<Paged<AdminUser>>('GET', `/admin/users?${qs(params)}`),
  adminUpdateUser: (id: string, body: { status?: 'active' | 'disabled'; isPlatformAdmin?: boolean }) => request<{ ok: true }>('PATCH', `/admin/users/${enc(id)}`, body),
  adminUnlockUser: (id: string) => request<{ ok: true }>('POST', `/admin/users/${enc(id)}/unlock`),
  adminSendReset: (id: string) => request<{ ok: true }>('POST', `/admin/users/${enc(id)}/send-reset`),
  adminAudit: (params: AuditFilters & { page?: number; pageSize?: number; action?: string; category?: string }) => request<Paged<AuditEntry>>('GET', `/admin/audit?${qs(params)}`),
  adminAuditSummary: (params: AuditFilters) => request<{ total: number; categories: AuditCategorySummary[] }>('GET', `/admin/audit/summary?${qs(params)}`),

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

  /** The current company's domains (read-only: the platform admin manages them). */
  listDomains: () => request<{ domains: Domain[] }>('GET', '/domains'),

  // ---- CRM ----
  listLeads: (q: LeadQuery) => request<LeadList>('GET', `/leads?${qs(q as Record<string, string | number | undefined>)}`),
  leadAssignees: () => request<PersonRef[]>('GET', '/leads/assignees'),
  getLead: (id: string) => request<LeadDetail>('GET', `/leads/${enc(id)}`),
  updateLead: (id: string, body: { status?: LeadStatus; assigneeId?: string | null }) => request<{ ok: true; changed: number }>('PATCH', `/leads/${enc(id)}`, body),
  bulkUpdateLeads: (body: { ids: string[]; status?: LeadStatus; assigneeId?: string | null }) => request<{ changed: number }>('POST', '/leads/bulk', body),
  addLeadActivity: (id: string, body: { type: string; body: string }) => request<LeadActivity>('POST', `/leads/${enc(id)}/activities`, body),
  addFollowUp: (id: string, body: { dueAt: string; note: string; assigneeId?: string | null }) => request<FollowUp>('POST', `/leads/${enc(id)}/follow-ups`, body),
  updateFollowUp: (id: string, body: { done?: boolean; dueAt?: string; note?: string }) => request<FollowUp>('PATCH', `/follow-ups/${enc(id)}`, body),
  deleteFollowUp: (id: string) => request<void>('DELETE', `/follow-ups/${enc(id)}`),
  listFollowUps: (params: { scope?: 'mine' | 'all'; when?: string; page?: number }) =>
    request<{ items: FollowUpItem[]; total: number; page: number; pageSize: number }>('GET', `/follow-ups?${qs(params)}`),
  followUpSummary: () => request<{ overdue: number; today: number }>('GET', '/follow-ups/summary'),
  listCustomers: (params: { q?: string; sort?: string; dir?: string; page?: number; pageSize?: number }) =>
    request<{ items: Customer[]; total: number; page: number; pageSize: number }>('GET', `/contacts?${qs(params)}`),
  getCustomer: (id: string) => request<CustomerDetail>('GET', `/contacts/${enc(id)}`),

  // ---- Analytics & reports ----
  analyticsOverview: (p: RangeParams) => request<AnalyticsOverview>('GET', `/analytics/overview?${qs(p as Record<string, string | undefined>)}`),
  analyticsForms: (p: RangeParams) =>
    request<{ range: { from: string; to: string }; compare: { from: string; to: string }; forms: FormPerformance[] }>('GET', `/analytics/forms?${qs(p as Record<string, string | undefined>)}`),
  report: (type: ReportType, p: RangeParams) => request<ReportData>('GET', `/reports/${type}?${qs({ ...(p as Record<string, string | undefined>), format: 'json' })}`),
  reportCsvUrl: (type: ReportType, p: RangeParams) => `/api/reports/${type}?${qs({ ...(p as Record<string, string | undefined>), format: 'csv' })}`,
};

/** Platform admin: add, verify and remove one company's domains. */
export function adminDomainApi(companyId: string) {
  const base = `/admin/companies/${enc(companyId)}/domains`;
  return {
    list: () => request<{ domains: Domain[] }>('GET', base),
    add: (hostname: string, includeSubdomains: boolean) => request<{ domain: Domain }>('POST', base, { hostname, includeSubdomains }),
    update: (id: string, body: { includeSubdomains: boolean }) => request<{ domain: Domain }>('PATCH', `${base}/${enc(id)}`, body),
    verify: (id: string, method?: VerifyMethod) =>
      request<{ domain: Domain; checks: CheckResult[] }>('POST', `${base}/${enc(id)}/verify`, method ? { method } : {}),
    remove: (id: string) => request<void>('DELETE', `${base}/${enc(id)}`),
  };
}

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
