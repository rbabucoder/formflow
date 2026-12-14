import { DEDUPE_TYPES, type FormField } from '../types';

export interface LeadSettingsValue {
  opensAt: string; // datetime-local value, '' = none
  closesAt: string;
  maxSubmissions: string; // '' = unlimited
  closedMessage: string;
  dedupeFields: string[];
  notifyEmailsText: string;
}

interface Props {
  value: LeadSettingsValue;
  fields: FormField[];
  submissionCount: number;
  onChange: (patch: Partial<LeadSettingsValue>) => void;
}

/** ISO → value for <input type="datetime-local"> in the user's time zone. */
export function isoToLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
export const localInputToIso = (v: string): string | null => (v ? new Date(v).toISOString() : null);

export function LeadSettings({ value, fields, submissionCount, onChange }: Props) {
  const dedupeCandidates = fields.filter((f) => DEDUPE_TYPES.has(f.type));
  const toggleDedupe = (id: string, on: boolean) =>
    onChange({ dedupeFields: on ? [...value.dedupeFields, id] : value.dedupeFields.filter((x) => x !== id) });

  return (
    <>
      <div className="card">
        <h3>Schedule &amp; limits</h3>
        <p className="muted small">Accept responses only in a window, e.g. while admissions are open. Leave empty for no limit.</p>
        <div className="field-grid">
          <label>
            <span className="lbl">Opens at</span>
            <input className="input" type="datetime-local" value={value.opensAt} onChange={(e) => onChange({ opensAt: e.target.value })} />
          </label>
          <label>
            <span className="lbl">Closes at</span>
            <input className="input" type="datetime-local" value={value.closesAt} onChange={(e) => onChange({ closesAt: e.target.value })} />
          </label>
          <label>
            <span className="lbl">Max responses</span>
            <input
              className="input"
              type="number"
              min={1}
              placeholder="Unlimited"
              value={value.maxSubmissions}
              onChange={(e) => onChange({ maxSubmissions: e.target.value })}
            />
            <span className="hint">{submissionCount} received so far</span>
          </label>
          <label className="span-2">
            <span className="lbl">Message when closed</span>
            <input className="input" maxLength={300} value={value.closedMessage} onChange={(e) => onChange({ closedMessage: e.target.value })} />
          </label>
        </div>
      </div>

      <div className="card">
        <h3>Duplicate prevention</h3>
        <p className="muted small">
          Block repeat entries: a second response with the same value is rejected. Emails are compared case-insensitively, and phone numbers by their last 10 digits.
        </p>
        {dedupeCandidates.length === 0 && <p className="small muted">Add an email, phone or short-text field to use this.</p>}
        {dedupeCandidates.map((f) => (
          <label key={f.id} className="checkbox-row domain-pick">
            <input type="checkbox" checked={value.dedupeFields.includes(f.id)} onChange={(e) => toggleDedupe(f.id, e.target.checked)} />
            One response per <strong>{f.label || f.id}</strong>
          </label>
        ))}
      </div>

      <div className="card">
        <h3>Email alerts</h3>
        <p className="muted small">Who gets an email for every new response (up to 5, separated by commas).</p>
        <textarea
          className="input"
          rows={2}
          placeholder="admissions@college.edu, counsellor@college.edu"
          value={value.notifyEmailsText}
          onChange={(e) => onChange({ notifyEmailsText: e.target.value })}
        />
      </div>
    </>
  );
}
