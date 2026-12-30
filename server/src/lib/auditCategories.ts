import type { Prisma } from '@prisma/client';

/**
 * Groups of activity-log actions, for the platform admin's log page. A category matches an action
 * when the action equals one of its `actions` or starts with one of its `prefixes`.
 * "security" deliberately overlaps "accounts": failed sign-ins are both account events and alerts.
 */
export const AUDIT_CATEGORIES = [
  { key: 'accounts', label: 'Sign-ins & accounts', prefixes: ['auth.'], actions: [] },
  { key: 'security', label: 'Security alerts', prefixes: ['access.'], actions: ['auth.login_failed', 'auth.login_blocked', 'auth.locked'] },
  { key: 'leads', label: 'Leads & CRM', prefixes: ['response.', 'responses.', 'lead.', 'leads.', 'followup.', 'report.'], actions: [] },
  { key: 'forms', label: 'Forms', prefixes: ['form.'], actions: [] },
  { key: 'team', label: 'Team & roles', prefixes: ['member.', 'invite.', 'role.', 'company.'], actions: [] },
  { key: 'domains', label: 'Domains', prefixes: ['domain.'], actions: [] },
  { key: 'webhooks', label: 'Webhooks', prefixes: ['webhook.'], actions: [] },
  { key: 'admin', label: 'Platform admin', prefixes: ['admin.'], actions: [] },
  { key: 'other', label: 'Other changes', prefixes: [], actions: ['request.other'] },
] as const satisfies readonly { key: string; label: string; prefixes: readonly string[]; actions: readonly string[] }[];

export type AuditCategory = (typeof AUDIT_CATEGORIES)[number]['key'];
export const AUDIT_CATEGORY_KEYS = AUDIT_CATEGORIES.map((c) => c.key) as [AuditCategory, ...AuditCategory[]];

export function categoryWhere(key: AuditCategory): Prisma.AuditLogWhereInput {
  const c = AUDIT_CATEGORIES.find((x) => x.key === key)!;
  return {
    OR: [
      ...c.prefixes.map((p) => ({ action: { startsWith: p } })),
      ...(c.actions.length ? [{ action: { in: [...c.actions] } }] : []),
    ],
  };
}
