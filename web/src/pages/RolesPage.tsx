import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../api';
import { useAuth } from '../auth';
import { canGrantRole } from '../permissions';
import type { AuthConfig, Permission, PermissionInfo, Role } from '../types';

// Same implications as the server: managing something includes seeing it.
const IMPLIES: Partial<Record<Permission, Permission[]>> = {
  'forms.manage': ['forms.view'],
  'forms.delete': ['forms.view'],
  'responses.view': ['forms.view'],
  'responses.export': ['responses.view', 'forms.view'],
  'responses.delete': ['responses.view', 'forms.view'],
  'webhooks.view': ['forms.view'],
  'webhooks.manage': ['webhooks.view', 'forms.view'],
  'team.manage': ['team.view'],
  'roles.manage': ['team.view'],
  'leads.manage': ['responses.view', 'forms.view'],
  'leads.assign': ['leads.manage', 'responses.view', 'forms.view'],
  'analytics.view': ['forms.view'],
};

function withImplied(set: Set<Permission>): Set<Permission> {
  const out = new Set(set);
  for (const p of set) for (const i of IMPLIES[p] ?? []) out.add(i);
  return out;
}

/** Permissions that some other selected permission depends on (shown checked and locked). */
function requiredBy(set: Set<Permission>): Map<Permission, Permission> {
  const out = new Map<Permission, Permission>();
  for (const p of set) for (const i of IMPLIES[p] ?? []) if (!out.has(i)) out.set(i, p);
  return out;
}

export function RolesPage() {
  const { me, can } = useAuth();
  const canEdit = can('roles.manage');
  const [roles, setRoles] = useState<Role[] | null>(null);
  const [catalog, setCatalog] = useState<AuthConfig['permissions'] | null>(null);
  const [editing, setEditing] = useState<Role | 'new' | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const [r, c] = await Promise.all([api.listRoles(), api.authConfig()]);
      setRoles(r.items);
      setCatalog(c.permissions);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const total = catalog ? Object.keys(catalog).length : 0;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Roles</h1>
          <p className="muted">Decide what each kind of user in {me?.org?.name} can do. Changes apply to everyone with the role straight away.</p>
        </div>
        {canEdit && (
          <button className="btn btn-primary" onClick={() => setEditing('new')}>
            + New role
          </button>
        )}
      </header>
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}
      {!roles && !error && <div className="muted">Loading…</div>}

      <div className="role-grid">
        {roles?.map((r) => {
          const editable = canEdit && !r.isOwner && canGrantRole(me, r);
          return (
            <div key={r.id} className="card role-card">
              <div className="row-between">
                <h3>
                  {r.name} {r.isOwner && <span className="badge badge-amber">Built-in</span>}
                </h3>
                <span className="muted small">
                  {r.memberCount} member{r.memberCount === 1 ? '' : 's'}
                  {r.inviteCount ? ` · ${r.inviteCount} invited` : ''}
                </span>
              </div>
              <p className="muted small role-desc">{r.description || 'No description'}</p>
              <div className="meter" title={`${r.permissions.length} of ${total} permissions`}>
                <span style={{ width: `${total ? (r.permissions.length / total) * 100 : 0}%` }} />
              </div>
              <div className="chips">
                {r.isOwner ? (
                  <span className="chip">Everything</span>
                ) : (
                  r.permissions.map((p) => (
                    <span key={p} className="chip" title={catalog?.[p]?.description}>
                      {catalog?.[p]?.label ?? p}
                    </span>
                  ))
                )}
              </div>
              {canEdit && (
                <div className="role-actions">
                  {editable ? (
                    <button className="btn btn-secondary btn-sm" onClick={() => setEditing(r)}>
                      Edit
                    </button>
                  ) : (
                    <span className="hint">{r.isOwner ? 'The Owner role always has full access.' : "Has permissions you don't, so you can't edit it."}</span>
                  )}
                  {canEdit && (
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={() => setEditing({ ...r, id: '', name: `${r.name} copy`, isOwner: false, memberCount: 0, inviteCount: 0 })}
                    >
                      Duplicate
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {editing && catalog && (
        <RoleEditor
          role={editing === 'new' ? null : editing}
          catalog={catalog}
          onClose={() => setEditing(null)}
          onSaved={async (msg) => {
            setEditing(null);
            setNotice(msg);
            await load();
          }}
        />
      )}
    </div>
  );
}

function RoleEditor({ role, catalog, onClose, onSaved }: { role: Role | null; catalog: Record<Permission, PermissionInfo>; onClose: () => void; onSaved: (msg: string) => void }) {
  const { me } = useAuth();
  const isEdit = !!role?.id;
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [picked, setPicked] = useState<Set<Permission>>(new Set(role?.permissions ?? []));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const effective = useMemo(() => withImplied(picked), [picked]);
  const locked = useMemo(() => requiredBy(picked), [picked]);
  const groups = useMemo(() => {
    const g = new Map<string, Permission[]>();
    for (const [key, info] of Object.entries(catalog) as [Permission, PermissionInfo][]) g.set(info.group, [...(g.get(info.group) ?? []), key]);
    return [...g.entries()];
  }, [catalog]);
  const mine = new Set(me?.role?.isOwner ? (Object.keys(catalog) as Permission[]) : (me?.permissions ?? []));

  function toggle(p: Permission) {
    const next = new Set(effective);
    if (next.has(p)) next.delete(p);
    else next.add(p);
    setPicked(next);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const body = { name: name.trim(), description: description.trim(), permissions: [...effective] };
    try {
      if (isEdit) await api.updateRole(role!.id, body);
      else await api.createRole(body);
      onSaved(isEdit ? `Saved "${body.name}".` : `Created "${body.name}".`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!role || !window.confirm(`Delete the role "${role.name}"?`)) return;
    setBusy(true);
    try {
      await api.deleteRole(role.id);
      onSaved(`Deleted "${role.name}".`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  const removingOwnAccess = isEdit && me?.role?.id === role!.id && [...(role!.permissions ?? [])].some((p) => !effective.has(p));

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <form className="drawer drawer-wide" role="dialog" aria-modal="true" aria-label="Role" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <div className="drawer-head">
          <div>
            <div className="muted small">{isEdit ? 'Edit role' : 'New role'}</div>
            <h2>{name || 'Untitled role'}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="drawer-body">
          <label className="stack">
            <span className="lbl">Role name</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={40} placeholder="e.g. Counsellor, Campus admin, Marketing" autoFocus />
          </label>
          <label className="stack">
            <span className="lbl">Description</span>
            <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} placeholder="What people with this role do" />
          </label>

          <div className="row-between">
            <div className="section-title">Permissions</div>
            <span className="muted small">{effective.size} selected</span>
          </div>
          {groups.map(([group, keys]) => (
            <fieldset key={group} className="perm-group">
              <legend>{group}</legend>
              {keys.map((p) => {
                const info = catalog[p];
                const requiredFor = locked.get(p);
                const notMine = !mine.has(p);
                return (
                  <label key={p} className={`perm-row${notMine ? ' disabled' : ''}`}>
                    <input type="checkbox" checked={effective.has(p)} disabled={notMine || !!requiredFor} onChange={() => toggle(p)} />
                    <span>
                      <span className="strong">{info.label}</span>
                      <span className="muted small block">
                        {info.description}
                        {requiredFor && ` · included with "${catalog[requiredFor].label}"`}
                        {notMine && " · you don't have this, so you can't grant it"}
                      </span>
                    </span>
                  </label>
                );
              })}
            </fieldset>
          ))}
          {removingOwnAccess && <div className="alert alert-warn">This is your own role. Removing permissions also removes them from you.</div>}
          {error && <div className="alert alert-error">{error}</div>}
        </div>
        <div className="drawer-foot">
          {isEdit ? (
            <button type="button" className="btn btn-danger" onClick={remove} disabled={busy || role!.memberCount > 0 || role!.inviteCount > 0} title={role!.memberCount || role!.inviteCount ? 'Move its members to another role first' : undefined}>
              Delete role
            </button>
          ) : (
            <span />
          )}
          <div className="row-gap">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={busy || effective.size === 0}>
              {busy ? 'Saving…' : isEdit ? 'Save role' : 'Create role'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
