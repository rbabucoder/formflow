import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, errorMessage } from '../api';
import { useAuth } from '../auth';
import type { Availability, Form } from '../types';

const AVAILABILITY: Record<Availability, { label: string; cls: string }> = {
  open: { label: 'Active', cls: 'badge-green' },
  paused: { label: 'Paused', cls: 'badge-gray' },
  scheduled: { label: 'Scheduled', cls: 'badge-amber' },
  closed: { label: 'Closed', cls: 'badge-gray' },
  full: { label: 'Limit reached', cls: 'badge-amber' },
};

/** Responses ÷ widget loads, capped at 100% (responses sent straight to the API have no matching view). */
function rate(subs: number, views: number): string {
  if (!views) return '—';
  return `${Math.min(100, Math.round((subs / views) * 1000) / 10)}%`;
}
const conversion = (f: Form) => rate(f.submissionCount ?? 0, f.viewCount);

export function FormsPage() {
  const navigate = useNavigate();
  const [forms, setForms] = useState<Form[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { can } = useAuth();
  const canEdit = can('forms.manage');

  useEffect(() => {
    api
      .listForms()
      .then((r) => setForms(r.forms))
      .catch((e) => setError(errorMessage(e)));
  }, []);

  async function createForm() {
    setBusy(true);
    setError('');
    try {
      const { form } = await api.createForm();
      navigate(`/forms/${form.id}`);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  async function duplicate(id: string) {
    setBusy(true);
    try {
      const { form } = await api.duplicateForm(id);
      navigate(`/forms/${form.id}`);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  const totals = forms?.reduce((t, f) => ({ views: t.views + f.viewCount, subs: t.subs + (f.submissionCount ?? 0) }), { views: 0, subs: 0 });

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Forms</h1>
          <p className="muted">Create a form, then embed it on your website with one snippet.</p>
        </div>
        {canEdit && (
          <button className="btn btn-primary" onClick={createForm} disabled={busy}>
            {busy ? 'Working…' : '+ New form'}
          </button>
        )}
      </header>

      {error && <div className="alert alert-error">{error}</div>}
      {forms === null && !error && <div className="muted">Loading…</div>}

      {totals && forms && forms.length > 0 && (
        <div className="stats">
          <div className="stat">
            <span className="stat-label">Forms</span>
            <span className="stat-value">{forms.length}</span>
          </div>
          <div className="stat">
            <span className="stat-label">Views</span>
            <span className="stat-value">{totals.views.toLocaleString()}</span>
          </div>
          <div className="stat">
            <span className="stat-label">Responses</span>
            <span className="stat-value">{totals.subs.toLocaleString()}</span>
          </div>
          <div className="stat">
            <span className="stat-label">Conversion</span>
            <span className="stat-value">{rate(totals.subs, totals.views)}</span>
          </div>
        </div>
      )}

      {forms?.length === 0 && (
        <div className="empty">
          <h3>No forms yet</h3>
          <p className="muted">Start with a ready-made enquiry form (name, email, mobile) and customize it.</p>
          {canEdit ? (
            <button className="btn btn-primary" onClick={createForm} disabled={busy}>
              Create your first form
            </button>
          ) : (
            <p className="muted small">Ask someone who can edit forms to create one.</p>
          )}
        </div>
      )}

      {forms && forms.length > 0 && (
        <div className="card no-pad scroll-x">
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Status</th>
                <th className="num">Views</th>
                <th className="num">Responses</th>
                <th className="num">Conversion</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {forms.map((f) => (
                <tr key={f.id}>
                  <td>
                    <Link to={`/forms/${f.id}`} className="strong">
                      {f.name}
                    </Link>
                    <div className="muted small">
                      {f.fields.length} fields · updated {new Date(f.updatedAt).toLocaleDateString()}
                      {f.webhookCount > 0 && ` · ${f.webhookCount} webhook${f.webhookCount === 1 ? '' : 's'}`}
                    </div>
                  </td>
                  <td>
                    {(() => {
                      const a = AVAILABILITY[f.availability ?? (f.isActive ? 'open' : 'paused')];
                      return <span className={`badge ${a.cls}`}>{a.label}</span>;
                    })()}
                  </td>
                  <td className="num">{f.viewCount}</td>
                  <td className="num">{f.submissionCount ?? 0}</td>
                  <td className="num">{conversion(f)}</td>
                  <td className="actions">
                    <Link className="btn btn-secondary btn-sm" to={`/forms/${f.id}`}>
                      {canEdit ? 'Edit' : 'View'}
                    </Link>
                    {can('responses.view') && (
                      <Link className="btn btn-secondary btn-sm" to={`/responses?form=${f.id}`}>
                        Responses
                      </Link>
                    )}
                    {canEdit && (
                      <button className="btn btn-ghost btn-sm" onClick={() => duplicate(f.id)} disabled={busy} title="Duplicate">
                        Duplicate
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
