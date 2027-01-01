import { z, type ZodError } from 'zod';
import { leadMetaSchema } from './leads.js';

export const FIELD_TYPES = ['text', 'email', 'phone', 'number', 'textarea', 'select', 'radio', 'checkbox', 'date'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

const OPTION_TYPES: ReadonlySet<FieldType> = new Set<FieldType>(['select', 'radio', 'checkbox']);
const LENGTH_TYPES: ReadonlySet<FieldType> = new Set<FieldType>(['text', 'textarea']);
const PATTERN_TYPES: ReadonlySet<FieldType> = new Set<FieldType>(['text', 'phone']);
export const HONEYPOT_KEY = '_hp';
export const TOKEN_KEY = '_t';
export const META_KEY = '_meta';
export const POW_KEY = '_pow';
const RESERVED_IDS = new Set([HONEYPOT_KEY, TOKEN_KEY, META_KEY, POW_KEY]);

/**
 * Preset validation patterns. Users pick from these instead of writing their own regex,
 * so no one can store a catastrophic-backtracking regex (ReDoS) that we'd run on every submission.
 * The same source/flags are sent to the widget, so browser and server validate identically.
 */
export const PATTERNS = {
  letters: { label: 'Letters only', source: "^[\\p{L}][\\p{L}\\s.'-]*$", flags: 'u', message: 'Use letters only' },
  alphanumeric: { label: 'Letters & numbers', source: '^[A-Za-z0-9]+$', flags: '', message: 'Use only letters and numbers, no spaces' },
  digits: { label: 'Digits only', source: '^[0-9]+$', flags: '', message: 'Use digits only' },
  in_mobile: {
    label: 'Indian mobile (10 digits)',
    source: '^(?:\\+91[\\s-]?|0)?[6-9][0-9]{4}[\\s-]?[0-9]{5}$',
    flags: '',
    message: 'Enter a valid 10-digit Indian mobile number',
  },
  in_pincode: { label: 'Indian PIN code', source: '^[1-9][0-9]{5}$', flags: '', message: 'Enter a valid 6-digit PIN code' },
  pan: { label: 'PAN number', source: '^[A-Z]{5}[0-9]{4}[A-Z]$', flags: 'i', message: 'Enter a valid PAN, e.g. ABCDE1234F' },
} as const;
export type PatternKey = keyof typeof PATTERNS;
const PATTERN_KEYS = Object.keys(PATTERNS) as [PatternKey, ...PatternKey[]];

const PHONE_RE = /^\+?[0-9][0-9\s\-().]{5,19}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Definition of a single form field, as stored on the form. */
export const fieldSchema = z
  .object({
    id: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,39}$/, 'Field ID must start with a letter and use only a-z, 0-9 and _ (max 40)'),
    label: z.string().trim().min(1, 'Label is required').max(120),
    type: z.enum(FIELD_TYPES),
    required: z.boolean().default(false),
    placeholder: z.string().trim().max(120).optional(),
    options: z.array(z.string().trim().min(1, 'Options cannot be empty').max(100)).max(50).optional(),
    minLength: z.number().int().min(0).max(5000).optional(),
    maxLength: z.number().int().min(1).max(5000).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    pattern: z.enum(PATTERN_KEYS).optional(),
    dateRule: z.enum(['any', 'past', 'future']).optional(),
  })
  .strict()
  .superRefine((f, ctx) => {
    if (OPTION_TYPES.has(f.type)) {
      if (!f.options || f.options.length === 0) {
        ctx.addIssue({ code: 'custom', path: ['options'], message: 'Add at least one option' });
      } else if (new Set(f.options.map((o) => o.toLowerCase())).size !== f.options.length) {
        ctx.addIssue({ code: 'custom', path: ['options'], message: 'Options must be unique' });
      }
    }
    if (LENGTH_TYPES.has(f.type) && f.minLength != null && f.maxLength != null && f.minLength > f.maxLength) {
      ctx.addIssue({ code: 'custom', path: ['minLength'], message: 'Min length cannot be greater than max length' });
    }
    if (f.type === 'number' && f.min != null && f.max != null && f.min > f.max) {
      ctx.addIssue({ code: 'custom', path: ['min'], message: 'Minimum cannot be greater than maximum' });
    }
  })
  // Drop rules that don't apply to the field's type, so stored definitions stay clean.
  .transform((f): FormField => ({
    id: f.id,
    label: f.label,
    type: f.type,
    required: f.required,
    placeholder: OPTION_TYPES.has(f.type) && f.type !== 'select' ? undefined : f.placeholder || undefined,
    options: OPTION_TYPES.has(f.type) ? f.options : undefined,
    minLength: LENGTH_TYPES.has(f.type) && f.minLength ? f.minLength : undefined,
    maxLength: LENGTH_TYPES.has(f.type) ? f.maxLength : undefined,
    min: f.type === 'number' ? f.min : undefined,
    max: f.type === 'number' ? f.max : undefined,
    pattern: PATTERN_TYPES.has(f.type) ? f.pattern : undefined,
    dateRule: f.type === 'date' && f.dateRule !== 'any' ? f.dateRule : undefined,
  }));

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
  pattern?: PatternKey;
  dateRule?: 'past' | 'future';
}

export const fieldsSchema = z
  .array(fieldSchema)
  .min(1, 'Add at least one field')
  .max(50, 'A form can have at most 50 fields')
  .superRefine((fields, ctx) => {
    const seen = new Set<string>();
    fields.forEach((f, i) => {
      if (seen.has(f.id)) {
        ctx.addIssue({ code: 'custom', path: [i, 'id'], message: `Duplicate field ID "${f.id}"` });
      }
      if (RESERVED_IDS.has(f.id)) {
        ctx.addIssue({ code: 'custom', path: [i, 'id'], message: `"${f.id}" is reserved` });
      }
      seen.add(f.id);
    });
  });

/** Field as sent to the public widget: adds the pattern's regex so the browser validates like the server. */
export function toPublicField(f: FormField) {
  const p = f.pattern ? PATTERNS[f.pattern] : undefined;
  return p ? { ...f, patternSource: p.source, patternFlags: p.flags, patternMessage: p.message } : f;
}

function emptyToUndefined(v: unknown): unknown {
  if (v === null || v === undefined) return undefined;
  if (typeof v === 'string' && v.trim() === '') return undefined;
  if (Array.isArray(v) && v.length === 0) return undefined;
  return v;
}

const REQUIRED = 'This field is required';

/** Error builder: "required" when the value is missing, otherwise the given message. */
const msg = (text: string) => (iss: { input?: unknown }) => (iss.input === undefined ? REQUIRED : text);

const isoDay = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

function fieldValidator(f: FormField): z.ZodType {
  const optionsEnum = () => z.enum(f.options as [string, ...string[]], { error: msg('Choose one of the listed options') });
  const str = (text = 'Enter text') => z.string({ error: msg(text) });
  const pattern = f.pattern ? PATTERNS[f.pattern] : undefined;
  const patternRe = pattern ? new RegExp(pattern.source, pattern.flags) : undefined;

  let base: z.ZodType;
  switch (f.type) {
    case 'text':
    case 'textarea': {
      const max = f.maxLength ?? (f.type === 'text' ? 500 : 5000);
      let s = str().trim().max(max, `Keep it under ${max} characters`);
      if (f.minLength) s = s.min(f.minLength, `Enter at least ${f.minLength} characters`);
      if (patternRe && pattern) s = s.regex(patternRe, pattern.message);
      base = f.pattern === 'pan' ? s.transform((v) => v.toUpperCase()) : s;
      break;
    }
    case 'email':
      base = str()
        .trim()
        .toLowerCase()
        .pipe(z.email({ error: 'Enter a valid email address' }).max(254, 'Enter a valid email address'));
      break;
    case 'phone':
      base = patternRe && pattern ? str().trim().regex(patternRe, pattern.message) : str().trim().regex(PHONE_RE, 'Enter a valid phone number');
      break;
    case 'number': {
      let n = z.number({ error: msg('Enter a valid number') });
      if (f.min != null) n = n.min(f.min, `Must be at least ${f.min}`);
      if (f.max != null) n = n.max(f.max, `Must be at most ${f.max}`);
      base = z.preprocess((v) => (typeof v === 'string' ? Number(v.trim()) : v), n);
      break;
    }
    case 'date': {
      // One day of slack either way so time zones never reject a legitimate "today".
      let d = str('Enter a valid date')
        .regex(DATE_RE, 'Enter a valid date')
        .refine((s) => !Number.isNaN(Date.parse(s)), 'Enter a valid date');
      if (f.dateRule === 'past') d = d.refine((s) => s <= isoDay(1), 'Date must be in the past');
      if (f.dateRule === 'future') d = d.refine((s) => s >= isoDay(-1), 'Date must be in the future');
      base = d;
      break;
    }
    case 'select':
    case 'radio':
      base = optionsEnum();
      break;
    case 'checkbox':
      base = z
        .array(optionsEnum(), { error: msg('Choose from the listed options') })
        .max(f.options?.length ?? 0)
        .transform((a) => [...new Set(a)]);
      break;
  }
  return z.preprocess(emptyToUndefined, f.required ? base : base.optional());
}

/** Builds a strict validator for a submission against the form's current fields. */
export function buildSubmissionSchema(fields: FormField[]) {
  const shape: Record<string, z.ZodType> = {
    [HONEYPOT_KEY]: z.string().max(500).optional(),
    [TOKEN_KEY]: z.string().max(200).optional(), // checked separately (formToken.ts)
    [POW_KEY]: z.union([z.string().max(20), z.number()]).optional(), // checked separately (captcha.ts)
    // Lead source is best-effort: malformed tracking data is dropped, never blocks a real lead.
    [META_KEY]: leadMetaSchema.optional().catch(undefined),
  };
  for (const f of fields) shape[f.id] = fieldValidator(f);
  return z.object(shape).strict();
}

/** Turns a ZodError into `{ fieldId: "message" }` for the widget to show inline. */
export function formatSubmissionErrors(error: ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    let key = String(issue.path[0] ?? '_form');
    let message = issue.message;
    if (issue.code === 'unrecognized_keys') {
      key = '_form';
      message = `Unknown fields: ${issue.keys.join(', ')}`;
    }
    out[key] ??= message;
  }
  return out;
}

export const DEFAULT_FIELDS: FormField[] = [
  { id: 'full_name', label: 'Full name', type: 'text', required: true, placeholder: 'Your name', minLength: 2, pattern: 'letters' },
  { id: 'email', label: 'Email', type: 'email', required: true, placeholder: 'you@example.com' },
  { id: 'phone', label: 'Mobile number', type: 'phone', required: true, placeholder: '98765 43210', pattern: 'in_mobile' },
];
