import { LENGTH_TYPES, OPTION_TYPES, type FormField } from './types';

/**
 * Editor-side checks that mirror the server's form-definition rules,
 * so problems are shown next to the field before saving. The server still re-validates everything.
 */
export interface EditorIssues {
  form: string[];
  fields: Record<string, string[]>; // keyed by the editor's stable field key
}

const ID_RE = /^[a-z][a-z0-9_]{0,39}$/;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** "a@x.com, b@y.com\nc@z.com" → ["a@x.com", "b@y.com", "c@z.com"] */
export const parseEmailList = (text: string) =>
  text
    .split(/[\s,;]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

export function validateForm(
  meta: {
    name: string;
    submitLabel: string;
    successMessage: string;
    opensAt: string;
    closesAt: string;
    maxSubmissions: string;
    closedMessage: string;
    notifyEmailsText: string;
  },
  fields: (FormField & { uid: string })[],
): EditorIssues {
  const form: string[] = [];
  const byField: Record<string, string[]> = {};
  const add = (uid: string, msg: string) => (byField[uid] ??= []).push(msg);

  if (!meta.name.trim()) form.push('Form name is required');
  if (!meta.submitLabel.trim()) form.push('Submit button label is required');
  if (!meta.successMessage.trim()) form.push('Success message is required');
  if (!meta.closedMessage.trim()) form.push('"Form closed" message is required');
  if (fields.length === 0) form.push('Add at least one field');

  if (meta.opensAt && meta.closesAt && new Date(meta.closesAt) <= new Date(meta.opensAt)) form.push('Closing time must be after opening time');
  if (meta.maxSubmissions.trim()) {
    const n = Number(meta.maxSubmissions);
    if (!Number.isInteger(n) || n < 1) form.push('Response limit must be a whole number, 1 or more');
  }
  const emails = parseEmailList(meta.notifyEmailsText);
  const badEmails = emails.filter((e) => !EMAIL_RE.test(e));
  if (badEmails.length) form.push(`Not a valid email: ${badEmails.join(', ')}`);
  if (new Set(emails).size > 5) form.push('At most 5 notification emails');

  const seen = new Map<string, string>();
  for (const f of fields) {
    if (!f.label.trim()) add(f.uid, 'Label is required');
    if (!ID_RE.test(f.id)) add(f.uid, 'Field ID must start with a letter and use only a-z, 0-9, _');
    else if (seen.has(f.id)) add(f.uid, `Field ID "${f.id}" is used twice`);
    seen.set(f.id, f.uid);

    if (OPTION_TYPES.has(f.type)) {
      const opts = (f.options ?? []).map((o) => o.trim()).filter(Boolean);
      if (opts.length === 0) add(f.uid, 'Add at least one option');
      else if (new Set(opts.map((o) => o.toLowerCase())).size !== opts.length) add(f.uid, 'Options must be unique');
    }
    if (LENGTH_TYPES.has(f.type) && f.minLength != null && f.maxLength != null && f.minLength > f.maxLength) {
      add(f.uid, 'Min length cannot be greater than max length');
    }
    if (f.type === 'number' && f.min != null && f.max != null && f.min > f.max) add(f.uid, 'Minimum cannot be greater than maximum');
  }
  return { form, fields: byField };
}

export const issueCount = (i: EditorIssues) => i.form.length + Object.values(i.fields).reduce((n, list) => n + list.length, 0);
