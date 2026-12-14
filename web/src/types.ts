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
>;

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
