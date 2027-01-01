import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { api, errorMessage } from '../api';
import { useAuth } from '../auth';
import { EmbedCode } from '../components/EmbedCode';
import { FieldEditor } from '../components/FieldEditor';
import { FormPreview } from '../components/FormPreview';
import { isoToLocalInput, LeadSettings, localInputToIso, type LeadSettingsValue } from '../components/LeadSettings';
import { WebhooksPanel } from '../components/WebhooksPanel';
import {
  DEDUPE_TYPES,
  DEFAULT_CAPTCHA_LABEL,
  LENGTH_TYPES,
  OPTION_TYPES,
  PATTERN_TYPES,
  type CaptchaStyle,
  type Domain,
  type Form,
  type FormField,
  type PatternOption,
} from '../types';
import { issueCount, parseEmailList, validateForm } from '../validation';

/** Local editing state: a stable React key, and whether the ID should follow the label. */
type EditorField = FormField & { uid: string; autoId: boolean };

interface Meta extends LeadSettingsValue {
  name: string;
  submitLabel: string;
  successMessage: string;
  isActive: boolean;
  allowedHosts: string[];
  captcha: boolean;
  captchaStyle: CaptchaStyle;
  captchaLabel: string;
}

let uidCounter = 0;
const nextUid = () => `f${Date.now().toString(36)}${(uidCounter++).toString(36)}`;

function slugify(label: string): string {
  const s = label
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/_+$/, '')
    .slice(0, 36);
  return s || 'field';
}

function uniqueId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  let i = 2;
  while (taken.has(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}

const toEditor = (fields: FormField[]): EditorField[] => fields.map((f) => ({ ...f, uid: nextUid(), autoId: false }));

/** Sends only what applies to the field's type (the server strips the rest too). */
function toPayloadField(f: EditorField): FormField {
  const out: FormField = { id: f.id, label: f.label.trim(), type: f.type, required: f.required };
  const placeholder = f.placeholder?.trim();
  if (placeholder && (!OPTION_TYPES.has(f.type) || f.type === 'select')) out.placeholder = placeholder;
  if (OPTION_TYPES.has(f.type)) out.options = (f.options ?? []).map((o) => o.trim()).filter(Boolean);
  if (LENGTH_TYPES.has(f.type)) {
    if (f.minLength) out.minLength = f.minLength;
    if (f.maxLength) out.maxLength = f.maxLength;
  }
  if (f.type === 'number') {
    if (f.min != null) out.min = f.min;
    if (f.max != null) out.max = f.max;
  }
  if (PATTERN_TYPES.has(f.type) && f.pattern) out.pattern = f.pattern;
  if (f.type === 'date' && f.dateRule) out.dateRule = f.dateRule;
  return out;
}

const metaFrom = (f: Form): Meta => ({
  name: f.name,
  submitLabel: f.submitLabel,
  successMessage: f.successMessage,
  isActive: f.isActive,
  allowedHosts: f.allowedHosts,
  captcha: f.captcha,
  captchaStyle: f.captchaStyle,
  captchaLabel: f.captchaLabel,
  opensAt: isoToLocalInput(f.opensAt),
  closesAt: isoToLocalInput(f.closesAt),
  maxSubmissions: f.maxSubmissions == null ? '' : String(f.maxSubmissions),
  closedMessage: f.closedMessage,
  dedupeFields: f.dedupeFields,
  notifyEmailsText: f.notifyEmails.join(', '),
});

export function FormEditorPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();

  const [form, setForm] = useState<Form | null>(null);
  const [meta, setMeta] = useState<Meta>({
    name: '',
    submitLabel: '',
    successMessage: '',
    isActive: true,
    allowedHosts: [],
    captcha: true,
    captchaStyle: 'checkbox',
    captchaLabel: DEFAULT_CAPTCHA_LABEL,
    opensAt: '',
    closesAt: '',
    maxSubmissions: '',
    closedMessage: '',
    dedupeFields: [],
    notifyEmailsText: '',
  });
  const [fields, setFields] = useState<EditorField[]>([]);
  const [domains, setDomains] = useState<Domain[]>([]);
  const [patterns, setPatterns] = useState<PatternOption[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [triedSave, setTriedSave] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const { can } = useAuth();
  const canEdit = can('forms.manage');
  const canSeeDomains = can('domains.view');

  const load = useCallback((f: Form) => {
    setForm(f);
    setMeta(metaFrom(f));
    setFields(toEditor(f.fields));
    setDirty(false);
    setTriedSave(false);
  }, []);

  useEffect(() => {
    api
      .getForm(id)
      .then((r) => load(r.form))
      .catch((e) => setError(errorMessage(e)));
    if (canSeeDomains) api.listDomains().then((r) => setDomains(r.domains)).catch(() => undefined);
    api.formMeta().then((r) => setPatterns(r.patterns)).catch(() => undefined);
  }, [id, load, canSeeDomains]);

  // Warn before closing the tab with unsaved changes.
  // Deep link from the Webhooks page: /forms/:id#webhooks
  const { hash } = useLocation();
  useEffect(() => {
    if (!form || !hash) return;
    const t = setTimeout(() => document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
    return () => clearTimeout(t);
  }, [form?.id, hash]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const issues = useMemo(() => validateForm(meta, fields), [meta, fields]);
  const totalIssues = issueCount(issues);

  const touch = () => {
    setDirty(true);
    setNotice('');
  };

  function updateMeta(patch: Partial<Meta>) {
    setMeta((m) => ({ ...m, ...patch }));
    touch();
  }

  function updateField(uid: string, patch: Partial<FormField>) {
    setFields((fs) =>
      fs.map((f) => {
        if (f.uid !== uid) return f;
        const next: EditorField = { ...f, ...patch };
        if (patch.id !== undefined) next.autoId = false;
        else if (patch.label !== undefined && f.autoId) {
          const taken = new Set(fs.filter((o) => o.uid !== uid).map((o) => o.id));
          next.id = uniqueId(slugify(patch.label), taken);
        }
        return next;
      }),
    );
    touch();
  }

  function addField() {
    setFields((fs) => {
      const taken = new Set(fs.map((f) => f.id));
      return [...fs, { uid: nextUid(), autoId: true, id: uniqueId('new_field', taken), label: 'New field', type: 'text', required: false }];
    });
    touch();
  }

  function moveField(uid: string, dir: -1 | 1) {
    setFields((fs) => {
      const i = fs.findIndex((f) => f.uid === uid);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= fs.length) return fs;
      const copy = [...fs];
      [copy[i], copy[j]] = [copy[j]!, copy[i]!];
      return copy;
    });
    touch();
  }

  function removeField(uid: string) {
    setFields((fs) => fs.filter((f) => f.uid !== uid));
    touch();
  }

  function toggleHost(host: string, on: boolean) {
    updateMeta({ allowedHosts: on ? [...meta.allowedHosts, host] : meta.allowedHosts.filter((h) => h !== host) });
  }

  async function save() {
    setTriedSave(true);
    if (totalIssues > 0) {
      setError(`Fix ${totalIssues} problem${totalIssues === 1 ? '' : 's'} before saving.`);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const { form: saved } = await api.updateForm(id, {
        name: meta.name.trim(),
        submitLabel: meta.submitLabel.trim(),
        successMessage: meta.successMessage.trim(),
        isActive: meta.isActive,
        allowedHosts: meta.allowedHosts,
        captcha: meta.captcha,
        captchaStyle: meta.captchaStyle,
        captchaLabel: meta.captchaLabel.trim() || DEFAULT_CAPTCHA_LABEL,
        opensAt: localInputToIso(meta.opensAt),
        closesAt: localInputToIso(meta.closesAt),
        maxSubmissions: meta.maxSubmissions.trim() ? Number(meta.maxSubmissions) : null,
        closedMessage: meta.closedMessage.trim(),
        // Drop checks for fields that were deleted or changed type.
        dedupeFields: meta.dedupeFields.filter((d) => fields.some((f) => f.id === d && DEDUPE_TYPES.has(f.type))),
        notifyEmails: [...new Set(parseEmailList(meta.notifyEmailsText))],
        fields: fields.map(toPayloadField),
      });
      load(saved);
      setNotice('Saved');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  async function duplicate() {
    try {
      const { form: copy } = await api.duplicateForm(id);
      navigate(`/forms/${copy.id}`);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function remove() {
    if (!window.confirm('Delete this form and all its responses? This cannot be undone.')) return;
    try {
      await api.deleteForm(id);
      setDirty(false);
      navigate('/forms');
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  if (!form) {
    return <div className="page">{error ? <div className="alert alert-error">{error}</div> : <div className="muted">Loading…</div>}</div>;
  }

  const verifiedDomains = domains.filter((d) => d.verified);
  const showIssues = triedSave || totalIssues > 0;

  return (
    <div className="page page-wide">
      <header className="page-head sticky-head">
        <div className="grow">
          <Link to="/forms" className="muted small">
            ← All forms
          </Link>
          <input
            className={`title-input ${showIssues && !meta.name.trim() ? 'invalid' : ''}`}
            value={meta.name}
            maxLength={120}
            onChange={(e) => updateMeta({ name: e.target.value })}
            aria-label="Form name"
            placeholder="Form name"
          />
        </div>
        <div className="head-actions">
          <label className="toggle">
            <input type="checkbox" checked={meta.isActive} onChange={(e) => updateMeta({ isActive: e.target.checked })} disabled={!canEdit} />
            <span>{meta.isActive ? 'Active' : 'Paused'}</span>
          </label>
          {can('responses.view') && (
            <Link className="btn btn-secondary" to={`/responses?form=${id}`}>
              Responses
            </Link>
          )}
          {canEdit ? (
            <button className="btn btn-primary" onClick={save} disabled={saving || !dirty}>
              {saving ? 'Saving…' : dirty ? (totalIssues ? `Save (${totalIssues} issue${totalIssues === 1 ? '' : 's'})` : 'Save changes') : notice || 'Saved'}
            </button>
          ) : (
            <span className="badge badge-gray">View only</span>
          )}
        </div>
      </header>

      {error && <div className="alert alert-error">{error}</div>}
      {showIssues && issues.form.length > 0 && (
        <div className="alert alert-error">
          {issues.form.map((m) => (
            <div key={m}>• {m}</div>
          ))}
        </div>
      )}

      <div className="editor">
        <section className="editor-main">
          {/* A disabled fieldset turns every control inside into read-only for roles that can't edit forms. */}
          <fieldset className="plain-fieldset" disabled={!canEdit}>
          <h2 className="section-title">Fields</h2>
          {fields.map((f, i) => (
            <FieldEditor
              key={f.uid}
              field={f}
              index={i}
              count={fields.length}
              patterns={patterns}
              errors={issues.fields[f.uid]}
              onChange={(patch) => updateField(f.uid, patch)}
              onMove={(dir) => moveField(f.uid, dir)}
              onRemove={() => removeField(f.uid)}
            />
          ))}
          <button className="btn btn-dashed btn-block" onClick={addField} disabled={fields.length >= 50}>
            + Add field
          </button>

          <h2 className="section-title">Settings</h2>
          <div className="card">
            <label className="stack">
              <span className="lbl">Submit button label</span>
              <input className="input" value={meta.submitLabel} maxLength={40} onChange={(e) => updateMeta({ submitLabel: e.target.value })} />
            </label>
            <label className="stack">
              <span className="lbl">Message shown after submission</span>
              <textarea
                className="input"
                rows={2}
                maxLength={500}
                value={meta.successMessage}
                onChange={(e) => updateMeta({ successMessage: e.target.value })}
              />
            </label>
            <label className="checkbox-row">
              <input type="checkbox" checked={meta.captcha} onChange={(e) => updateMeta({ captcha: e.target.checked })} />
              <span>Spam protection (captcha)</span>
              <span className={`badge ${meta.captcha ? 'badge-green' : 'badge-amber'}`}>{meta.captcha ? 'On' : 'Off'}</span>
            </label>
            <p className="muted small">
              While the visitor fills the form, their browser solves a tiny puzzle in the background. It is instant for people but costly
              for bots sending fake entries. Recommended: keep it on.
            </p>
            {meta.captcha && (
              <div className="captcha-options">
                <label className="checkbox-row">
                  <input
                    type="radio"
                    name="captcha-style"
                    checked={meta.captchaStyle === 'checkbox'}
                    onChange={() => updateMeta({ captchaStyle: 'checkbox' })}
                  />
                  <span>
                    <strong>Tick box</strong> <span className="muted">&mdash; visitors tick a box before sending</span>
                  </span>
                </label>
                {meta.captchaStyle === 'checkbox' && (
                  <label className="stack captcha-label">
                    <span className="lbl">Tick box text</span>
                    <input
                      className="input"
                      value={meta.captchaLabel}
                      maxLength={60}
                      placeholder={DEFAULT_CAPTCHA_LABEL}
                      onChange={(e) => updateMeta({ captchaLabel: e.target.value })}
                    />
                  </label>
                )}
                <label className="checkbox-row">
                  <input
                    type="radio"
                    name="captcha-style"
                    checked={meta.captchaStyle === 'invisible'}
                    onChange={() => updateMeta({ captchaStyle: 'invisible' })}
                  />
                  <span>
                    <strong>Invisible</strong> <span className="muted">&mdash; nothing to click, the check runs in the background</span>
                  </span>
                </label>
              </div>
            )}
          </div>

          <div className="card">
            <h3>Where this form can run</h3>
            <p className="muted small">
              {meta.allowedHosts.length === 0
                ? 'Currently: all of your verified domains. Tick domains below to restrict this form to just those.'
                : `Restricted to ${meta.allowedHosts.length} domain${meta.allowedHosts.length === 1 ? '' : 's'}.`}
            </p>
            {domains.length === 0 && (
              <p className="small">
                No verified domains yet. Ask your FormFlow admin to add and verify your website's domain so this form can run there.
              </p>
            )}
            {domains.map((d) => (
              <label key={d.id} className="checkbox-row domain-pick">
                <input type="checkbox" checked={meta.allowedHosts.includes(d.hostname)} onChange={(e) => toggleHost(d.hostname, e.target.checked)} />
                <span className="mono">{d.hostname}</span>
                {d.includeSubdomains && <span className="muted small">+ subdomains</span>}
                <span className={`badge ${d.verified ? 'badge-green' : 'badge-amber'}`}>{d.verified ? 'Verified' : 'Not verified'}</span>
              </label>
            ))}
            {meta.allowedHosts.length > 0 && verifiedDomains.filter((d) => meta.allowedHosts.includes(d.hostname)).length === 0 && (
              <div className="alert alert-error">None of the selected domains is verified yet, so this form won't load anywhere (except localhost in development).</div>
            )}
          </div>

          <LeadSettings
            value={meta}
            fields={fields}
            submissionCount={form.submissionCount ?? 0}
            onChange={(patch) => updateMeta(patch)}
          />

          </fieldset>

          {can('webhooks.view') && <WebhooksPanel formId={id} fields={form.fields} />}

          {(canEdit || can('forms.delete')) && (
            <div className="danger-zone">
              {canEdit && (
                <button className="btn btn-secondary btn-sm" onClick={duplicate}>
                  Duplicate form
                </button>
              )}
              {can('forms.delete') && (
                <button className="btn btn-danger btn-sm" onClick={remove}>
                  Delete form
                </button>
              )}
            </div>
          )}
        </section>

        <aside className="editor-side">
          <div className="card">
            <div className="card-head">
              <h3>Live preview</h3>
              {dirty && <span className="badge badge-amber">Unsaved</span>}
            </div>
            <FormPreview name={meta.name} fields={fields} submitLabel={meta.submitLabel} captchaLabel={meta.captcha && meta.captchaStyle === 'checkbox' ? meta.captchaLabel : null} />
          </div>
          <EmbedCode publicKey={form.publicKey} />
        </aside>
      </div>
    </div>
  );
}
