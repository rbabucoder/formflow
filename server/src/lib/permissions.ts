/**
 * Permission catalogue. Companies build their own roles from these keys; the server checks
 * them on every request (the dashboard only hides what you can't use).
 */
export const PERMISSIONS = {
  'forms.view': { group: 'Forms', label: 'View forms', description: 'See forms, their settings and embed codes' },
  'forms.manage': { group: 'Forms', label: 'Create and edit forms', description: 'Create, edit, duplicate, publish and unpublish forms' },
  'forms.delete': { group: 'Forms', label: 'Delete forms', description: 'Permanently delete forms and all their responses' },
  'responses.view': { group: 'Responses', label: 'View responses', description: 'See leads and their details' },
  'responses.export': { group: 'Responses', label: 'Export responses', description: 'Download responses as CSV' },
  'responses.delete': { group: 'Responses', label: 'Delete responses', description: 'Delete individual or bulk responses' },
  'domains.view': { group: 'Domains', label: 'View domains', description: 'See websites and their verification status' },
  'domains.manage': { group: 'Domains', label: 'Manage domains', description: 'Add, verify and remove websites' },
  'webhooks.view': { group: 'Webhooks', label: 'View webhooks', description: 'See webhook endpoints and delivery logs' },
  'webhooks.manage': { group: 'Webhooks', label: 'Manage webhooks', description: 'Add, edit, test and redeliver webhooks' },
  'team.view': { group: 'Team', label: 'View team', description: 'See members, invites and roles' },
  'team.manage': { group: 'Team', label: 'Manage team', description: 'Invite and remove members, change their roles' },
  'roles.manage': { group: 'Team', label: 'Manage roles', description: 'Create, edit and delete roles' },
  'company.manage': { group: 'Company', label: 'Company settings', description: 'Rename the company' },
  'audit.view': { group: 'Company', label: 'View activity log', description: 'See who did what in the company' },
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];
const KNOWN = new Set<string>(ALL_PERMISSIONS);

export const isPermission = (p: string): p is Permission => KNOWN.has(p);

/** Viewing something is implied by managing it, so a role can never "manage" what it can't see. */
const IMPLIES: Partial<Record<Permission, Permission[]>> = {
  'forms.manage': ['forms.view'],
  'forms.delete': ['forms.view'],
  // The responses page is built from the forms' fields, and webhooks belong to forms.
  'responses.view': ['forms.view'],
  'responses.export': ['responses.view', 'forms.view'],
  'responses.delete': ['responses.view', 'forms.view'],
  'domains.manage': ['domains.view'],
  'webhooks.view': ['forms.view'],
  'webhooks.manage': ['webhooks.view', 'forms.view'],
  'team.manage': ['team.view'],
  'roles.manage': ['team.view'],
};

/** Drops unknown keys, adds implied ones, returns a stable sorted list. */
export function normalizePermissions(input: readonly string[]): Permission[] {
  const out = new Set<Permission>();
  for (const p of input) {
    if (!isPermission(p)) continue;
    out.add(p);
    for (const implied of IMPLIES[p] ?? []) out.add(implied);
  }
  return ALL_PERMISSIONS.filter((p) => out.has(p));
}

export function parsePermissions(json: string): Permission[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? normalizePermissions(v.filter((x): x is string => typeof x === 'string')) : [];
  } catch {
    return [];
  }
}

export const OWNER_ROLE_KEY = 'owner';

/** Roles every new company starts with. Only Owner is fixed; the rest are starting points the company can edit or delete. */
export const DEFAULT_ROLES: { key?: string; name: string; description: string; permissions: Permission[] }[] = [
  { key: OWNER_ROLE_KEY, name: 'Owner', description: 'Full access to everything. Cannot be edited or deleted.', permissions: ALL_PERMISSIONS },
  {
    name: 'Admin',
    description: 'Everything except changing roles and company settings',
    permissions: ALL_PERMISSIONS.filter((p) => p !== 'roles.manage' && p !== 'company.manage'),
  },
  {
    name: 'Editor',
    description: 'Builds forms and works with leads',
    permissions: normalizePermissions(['forms.manage', 'responses.export', 'domains.view', 'webhooks.view', 'team.view']),
  },
  {
    name: 'Viewer',
    description: 'Read-only access to forms and leads',
    permissions: normalizePermissions(['forms.view', 'responses.view']),
  },
];
