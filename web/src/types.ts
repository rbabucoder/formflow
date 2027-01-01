export type FieldType = 'text' | 'email' | 'phone' | 'number' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'date';

export const FIELD_TYPES: { value: FieldType; label: string }[] = [
  { value: 'text', label: 'Short text' },
  { value: 'textarea', label: 'Long text' },
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'Phone' },
  { value: 'number', label: 'Number' },
  { value: 'date', label: 'Date' },
  { value: 'select', label: 'Dropdown' },
  { value: 'radio', label: 'Single choice' },
  { value: 'checkbox', label: 'Multiple choice' },
];

export const OPTION_TYPES: ReadonlySet<FieldType> = new Set<FieldType>(['select', 'radio', 'checkbox']);
export const LENGTH_TYPES: ReadonlySet<FieldType> = new Set<FieldType>(['text', 'textarea']);
export const PATTERN_TYPES: ReadonlySet<FieldType> = new Set<FieldType>(['text', 'phone']);

export interface FormField {
  id: string;
  label: string;
  type: FieldType;
  required: boolean;
  placeholder?: string;
  options?: string[];
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  pattern?: string;
  dateRule?: 'past' | 'future';
}

export interface PatternOption {
  key: string;
  label: string;
  message: string;
}

export interface User {
  id: string;
  email: string;
  name: string;
  isPlatformAdmin: boolean;
  emailVerified: boolean;
}

export type Permission =
  | 'forms.view'
  | 'forms.manage'
  | 'forms.delete'
  | 'responses.view'
  | 'responses.export'
  | 'responses.delete'
  | 'leads.manage'
  | 'leads.assign'
  | 'analytics.view'
  | 'domains.view'
  | 'webhooks.view'
  | 'webhooks.manage'
  | 'team.view'
  | 'team.manage'
  | 'roles.manage'
  | 'company.manage';

export interface PermissionInfo {
  group: string;
  label: string;
  description: string;
}

export interface CompanyRef {
  id: string;
  name: string;
  slug: string;
}

/** The signed-in user, the company they're working in and what their role allows there. */
export interface Me {
  user: User;
  org: CompanyRef | null;
  role: { id: string; name: string; isOwner: boolean } | null;
  permissions: Permission[];
  suspendedOrg: string | null;
  companies: (CompanyRef & { role: string; suspended: boolean })[];
}

export interface AuthConfig {
  signupEnabled: boolean;
  passwordMin: number;
  permissions: Record<Permission, PermissionInfo>;
}

export interface Role {
  id: string;
  name: string;
  description: string;
  isOwner: boolean;
  permissions: Permission[];
  memberCount: number;
  inviteCount: number;
  createdAt: string;
}

export interface Member {
  id: string;
  joinedAt: string;
  isYou: boolean;
  user: { id: string; name: string; email: string; disabled: boolean; lastLoginAt: string | null; emailVerified: boolean };
  role: { id: string; name: string; isOwner: boolean };
}

export interface Invite {
  id: string;
  email: string;
  role: { id: string; name: string };
  expiresAt: string;
  createdAt: string;
  expired: boolean;
  /** Only when the server can't send email: the link to share by hand. */
  inviteUrl?: string;
  emailSent?: boolean;
}

export interface InvitePreview {
  email: string;
  company: string;
  role: string;
  invitedBy: string | null;
  expiresAt: string;
  accountExists: boolean;
  signedInAs: string | null;
}

export interface CompanyInfo extends CompanyRef {
  createdAt: string;
  memberCount: number;
  formCount: number;
}

export interface AuditCategorySummary {
  key: string;
  label: string;
  count: number;
}

export type AuditFilters = {
  scope?: 'platform' | 'all';
  companyId?: string;
  actor?: string;
  /** ISO date-times */
  from?: string;
  to?: string;
};

export interface AuditEntry {
  id: string;
  orgId?: string | null;
  /** Company name, in the platform admin's log. */
  company?: string | null;
  action: string;
  actorEmail: string;
  targetType: string | null;
  targetId: string | null;
  meta: Record<string, unknown>;
  ip: string | null;
  userAgent?: string | null;
  createdAt: string;
}

export interface SessionInfo {
  id: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AdminStats {
  companies: number;
  suspended: number;
  users: number;
  forms: number;
  responses30d: number;
}

export interface AdminCompany {
  id: string;
  name: string;
  slug: string;
  status: 'active' | 'suspended';
  createdAt: string;
  owners: string[];
  memberCount: number;
  pendingInvites: number;
  formCount: number;
  responseCount: number;
}

export interface AdminCompanyDetail {
  id: string;
  name: string;
  slug: string;
  status: 'active' | 'suspended';
  createdAt: string;
  formCount: number;
  domainCount: number;
  roleCount: number;
  members: { id: string; user: { id: string; name: string; email: string; disabled: boolean; lastLoginAt: string | null }; role: string; isOwner: boolean; joinedAt: string }[];
  invites: { id: string; email: string; role: string; expiresAt: string; expired: boolean }[];
}

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  status: 'active' | 'disabled';
  isPlatformAdmin: boolean;
  emailVerified: boolean;
  locked: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  companies: { id: string; name: string; role: string }[];
}

export interface Form {
  id: string;
  name: string;
  publicKey: string;
  fields: FormField[];
  submitLabel: string;
  successMessage: string;
  isActive: boolean;
  allowedHosts: string[];
  viewCount: number;
  opensAt: string | null;
  closesAt: string | null;
  maxSubmissions: number | null;
  closedMessage: string;
  dedupeFields: string[];
  notifyEmails: string[];
  /** Captcha (proof of work) on submissions */
  captcha: boolean;
  /** checkbox: visitors tick a box showing captchaLabel; invisible: nothing to click */
  captchaStyle: CaptchaStyle;
  captchaLabel: string;
  availability?: Availability;
  createdAt: string;
  updatedAt: string;
  submissionCount?: number;
  /** Active webhooks */
  webhookCount: number;
}

export type Availability = 'open' | 'paused' | 'scheduled' | 'closed' | 'full';

export type FormInput = Pick<
  Form,
  | 'name'
  | 'fields'
  | 'submitLabel'
  | 'successMessage'
  | 'isActive'
  | 'allowedHosts'
  | 'opensAt'
  | 'closesAt'
  | 'maxSubmissions'
  | 'closedMessage'
  | 'dedupeFields'
  | 'notifyEmails'
  | 'captcha'
  | 'captchaStyle'
  | 'captchaLabel'
>;

export type CaptchaStyle = 'checkbox' | 'invisible';
export const DEFAULT_CAPTCHA_LABEL = "I'm not a robot";

export const DEDUPE_TYPES: ReadonlySet<FieldType> = new Set<FieldType>(['email', 'phone', 'text']);

export interface LeadMeta {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_term?: string;
  utm_content?: string;
  pageUrl?: string;
  referrer?: string;
}

export type VerifyMethod = 'dns' | 'meta' | 'file';
export const METHOD_LABELS: Record<VerifyMethod, string> = { dns: 'DNS TXT record', meta: 'HTML meta tag', file: 'HTML file' };

export interface CheckResult {
  method: VerifyMethod;
  ok: boolean;
  detail: string;
}

export type DomainStatus = 'verified' | 'at_risk' | 'revoked' | 'pending';

export interface Domain {
  id: string;
  hostname: string;
  status: DomainStatus;
  verified: boolean;
  verifiedAt: string | null;
  method: VerifyMethod | null;
  includeSubdomains: boolean;
  lastCheckedAt: string | null;
  failedChecks: number;
  maxFailedChecks: number;
  lastError: string | null;
  reverifyEveryMinutes: number;
  instructions: {
    dns: { type: 'TXT'; name: string; value: string };
    meta: { tag: string; url: string };
    file: { url: string; path: string; content: string };
  };
  createdAt: string;
}

export interface Submission {
  id: string;
  data: Record<string, unknown>;
  originHost: string;
  webhookStatus: 'pending' | 'delivered' | 'failed' | null;
  webhookError: string | null;
  meta: LeadMeta;
  source: string;
  createdAt: string;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export type WebhookEventName = 'submission.created' | 'submission.deleted';
export const WEBHOOK_EVENTS: { value: WebhookEventName; label: string; hint: string }[] = [
  { value: 'submission.created', label: 'New response', hint: 'Sent when someone submits the form' },
  { value: 'submission.deleted', label: 'Response deleted', hint: 'Sent when you delete a response, so your CRM can remove it too' },
];

export interface WebhookHeader {
  name: string;
  value: string;
}

export interface WebhookInput {
  name: string;
  url: string;
  events: WebhookEventName[];
  format: 'json' | 'form';
  headers: WebhookHeader[];
  fieldMap: Record<string, string>;
  isActive: boolean;
}

export interface Webhook extends WebhookInput {
  id: string;
  formId: string;
  formName?: string;
  secret: string;
  disabledReason: string | null;
  consecutiveFailures: number;
  lastDeliveryAt: string | null;
  lastSuccessAt: string | null;
  createdAt: string;
  stats: { success: number; failed: number; pending: number };
}

export type DeliveryStatus = 'pending' | 'retrying' | 'success' | 'failed';

export interface WebhookDelivery {
  id: string;
  webhookId: string;
  webhookName: string;
  webhookUrl: string;
  formId: string;
  submissionId: string | null;
  event: WebhookEventName | 'ping';
  status: DeliveryStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string | null;
  responseStatus: number | null;
  error: string | null;
  durationMs: number | null;
  manual: boolean;
  redeliveryOf: string | null;
  redeliveredAt: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface DeliveryDetail extends WebhookDelivery {
  requestHeaders: Record<string, string> | null;
  requestBody: string | null;
  responseBody: string | null;
  attemptLog: { at: string; status?: number; error?: string; durationMs: number }[];
  payload?: unknown;
}

export interface DeliveryPage extends Page<WebhookDelivery> {
  counts: Partial<Record<DeliveryStatus, number>>;
}

export type FieldFilter =
  | { op: 'contains'; value: string }
  | { op: 'in'; values: string[] }
  | { op: 'between'; min?: string | number; max?: string | number }
  | { op: 'empty' }
  | { op: 'notEmpty' };

export type WebhookFilter = 'delivered' | 'failed' | 'pending' | 'none';

export interface ResponsesQuery {
  formId?: string;
  q?: string;
  from?: string;
  to?: string;
  source?: string;
  campaign?: string;
  website?: string;
  webhook?: WebhookFilter;
  filters?: Record<string, FieldFilter>;
  sort?: string;
  dir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface ResponseItem extends Submission {
  formId: string;
  formName: string;
  campaign: string | null;
}

export interface ResponsesResult extends Page<ResponseItem> {
  truncated: boolean;
  fields: FormField[] | null;
}

export interface Facet {
  value: string;
  count: number;
}

export interface Facets {
  sources: Facet[];
  campaigns: Facet[];
  websites: Facet[];
}

// ---------- CRM & analytics ----------

export type LeadStatus = 'new' | 'contacted' | 'interested' | 'converted' | 'lost';
export interface PersonRef {
  id: string;
  name: string;
  email: string;
  /** Role in the active company (from the team list). */
  role?: string;
}
export interface Lead {
  id: string;
  formId: string;
  formName: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  status: LeadStatus;
  assignee: PersonRef | null;
  source: string;
  campaign: string | null;
  contactId: string | null;
  createdAt: string;
  statusChangedAt: string | null;
  convertedAt: string | null;
  nextFollowUpAt: string | null;
}
export interface LeadQuery {
  status?: LeadStatus | '';
  assignee?: string;
  formId?: string;
  source?: string;
  from?: string;
  to?: string;
  q?: string;
  followUp?: 'overdue' | 'today' | 'upcoming' | 'none' | '';
  sort?: 'createdAt' | 'nextFollowUpAt' | 'statusChangedAt' | 'leadName' | 'status';
  dir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}
export interface LeadList {
  items: Lead[];
  total: number;
  counts: Record<LeadStatus, number>;
  page: number;
  pageSize: number;
}
export interface LeadActivity {
  id: string;
  type: string;
  body: string;
  userName: string;
  userId: string | null;
  meta: Record<string, unknown>;
  createdAt: string;
}
export interface FollowUp {
  id: string;
  dueAt: string;
  note: string;
  doneAt: string | null;
  assignee: PersonRef | null;
  doneBy?: PersonRef | null;
  createdAt?: string;
}
export interface LeadDetail extends Lead {
  data: Record<string, unknown>;
  fields: FormField[];
  meta: Record<string, string>;
  originHost: string;
  contact: { id: string; name: string; email: string | null; phone: string | null; otherLeads: { id: string; status: LeadStatus; createdAt: string; formName: string }[] } | null;
  activities: LeadActivity[];
  followUps: FollowUp[];
}
export interface FollowUpItem extends FollowUp {
  lead: { id: string; name: string | null; email: string | null; phone: string | null; status: LeadStatus; formName: string };
}
export interface Customer {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  leads: number;
  converted: number;
  lastStatus: LeadStatus | null;
  lastForm: string | null;
  lastLeadAt: string | null;
  createdAt: string;
}
export interface CustomerDetail {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  createdAt: string;
  leads: Lead[];
  activities: LeadActivity[];
}
export interface AnalyticsTotals {
  views: number;
  starts: number;
  submissions: number;
  incomplete: number;
  completionRate: number;
  formConversionRate: number;
  converted: number;
  convertedInPeriod: number;
  leadConversionRate: number;
  statusCounts: Record<LeadStatus, number>;
}
export interface FormPerformance {
  id: string;
  name: string;
  isActive: boolean;
  views: number;
  starts: number;
  submissions: number;
  incomplete: number;
  completionRate: number;
  conversionRate: number;
  converted: number;
  leadConversionRate: number;
  previous: { views: number; submissions: number; converted: number };
  change: number | null;
}
export type Interval = 'day' | 'week' | 'month' | 'year';
export interface SeriesPoint {
  bucket: string;
  views: number;
  starts: number;
  submissions: number;
  converted: number;
}
export interface TeamRow {
  id: string | null;
  name: string;
  email: string | null;
  role: string | null;
  assigned: number;
  byStatus: Record<LeadStatus, number>;
  converted: number;
  conversionRate: number;
  openFollowUps: number;
  overdueFollowUps: number;
}
export interface AnalyticsOverview {
  timezone: string;
  range: { from: string; to: string; interval: Interval };
  compare: { from: string; to: string };
  totals: AnalyticsTotals;
  previous: AnalyticsTotals;
  allTime: { submissions: number; converted: number; leadConversionRate: number };
  series: SeriesPoint[];
  sources: { source: string; leads: number; converted: number; conversionRate: number }[];
  topForms: FormPerformance[];
  team: TeamRow[];
}
export interface RangeParams {
  from?: string;
  to?: string;
  compareFrom?: string;
  compareTo?: string;
  formId?: string;
  interval?: Interval;
}
export type ReportType = 'forms' | 'leads' | 'conversions' | 'daily' | 'team';
export interface ReportData {
  type: ReportType;
  title: string;
  from: string;
  to: string;
  header: string[];
  rows: (string | number)[][];
}
