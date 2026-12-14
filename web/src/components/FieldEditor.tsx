import { FIELD_TYPES, LENGTH_TYPES, OPTION_TYPES, PATTERN_TYPES, type FieldType, type FormField, type PatternOption } from '../types';

interface Props {
  field: FormField;
  index: number;
  count: number;
  errors?: string[];
  patterns: PatternOption[];
  onChange: (patch: Partial<FormField>) => void;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
}

const PHONE_PATTERNS = new Set(['in_mobile', 'digits']);

/** Number input that maps '' to undefined. */
function NumberInput({ value, onChange, min, placeholder }: { value?: number; onChange: (v?: number) => void; min?: number; placeholder?: string }) {
  return (
    <input
      className="input"
      type="number"
      min={min}
      placeholder={placeholder}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
    />
  );
}

export function FieldEditor({ field, index, count, errors, patterns, onChange, onMove, onRemove }: Props) {
  const hasOptions = OPTION_TYPES.has(field.type);
  const hasPlaceholder = !hasOptions || field.type === 'select';
  const showPlaceholder = hasPlaceholder && field.type !== 'date';
  const patternChoices = field.type === 'phone' ? patterns.filter((p) => PHONE_PATTERNS.has(p.key)) : patterns;
  const hasRules = LENGTH_TYPES.has(field.type) || PATTERN_TYPES.has(field.type) || field.type === 'number' || field.type === 'date';

  return (
    <div className={`field-card ${errors?.length ? 'has-error' : ''}`}>
      <div className="field-card-head">
        <span className="field-index">{index + 1}</span>
        <input
          className="input input-strong"
          value={field.label}
          placeholder="Question / label"
          aria-label="Field label"
          onChange={(e) => onChange({ label: e.target.value })}
        />
        <div className="icon-group">
          <button type="button" className="icon-btn" title="Move up" disabled={index === 0} onClick={() => onMove(-1)}>
            ↑
          </button>
          <button type="button" className="icon-btn" title="Move down" disabled={index === count - 1} onClick={() => onMove(1)}>
            ↓
          </button>
          <button type="button" className="icon-btn danger" title="Remove field" onClick={onRemove}>
            ✕
          </button>
        </div>
      </div>

      <div className="field-grid">
        <label>
          <span className="lbl">Type</span>
          <select
            className="input"
            value={field.type}
            onChange={(e) => {
              const type = e.target.value as FieldType;
              const patch: Partial<FormField> = { type };
              if (OPTION_TYPES.has(type) && !field.options?.length) patch.options = ['Option 1', 'Option 2'];
              // Reset the format if it doesn't apply to the new type.
              if (field.pattern && (!PATTERN_TYPES.has(type) || (type === 'phone' && !PHONE_PATTERNS.has(field.pattern)))) patch.pattern = undefined;
              onChange(patch);
            }}
          >
            {FIELD_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </label>

        <label>
          <span className="lbl">Field ID</span>
          <input
            className="input mono"
            value={field.id}
            onChange={(e) => onChange({ id: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40) })}
          />
        </label>

        {showPlaceholder && (
          <label className="span-2">
            <span className="lbl">Placeholder</span>
            <input className="input" value={field.placeholder ?? ''} maxLength={120} onChange={(e) => onChange({ placeholder: e.target.value })} />
          </label>
        )}

        {hasOptions && (
          <label className="span-2">
            <span className="lbl">Options (one per line)</span>
            <textarea
              className="input"
              rows={Math.min(8, Math.max(3, field.options?.length ?? 3))}
              value={(field.options ?? []).join('\n')}
              onChange={(e) => onChange({ options: e.target.value.split('\n') })}
            />
          </label>
        )}

        <label className="checkbox-row span-2">
          <input type="checkbox" checked={field.required} onChange={(e) => onChange({ required: e.target.checked })} />
          Required
        </label>
      </div>

      {hasRules && (
        <details className="rules" open={Boolean(field.minLength || field.maxLength || field.min != null || field.max != null || field.pattern || field.dateRule)}>
          <summary>Validation rules</summary>
          <div className="field-grid">
            {PATTERN_TYPES.has(field.type) && (
              <label className="span-2">
                <span className="lbl">Format</span>
                <select className="input" value={field.pattern ?? ''} onChange={(e) => onChange({ pattern: e.target.value || undefined })}>
                  <option value="">{field.type === 'phone' ? 'Any phone number' : 'Any text'}</option>
                  {patternChoices.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {LENGTH_TYPES.has(field.type) && (
              <>
                <label>
                  <span className="lbl">Min length</span>
                  <NumberInput value={field.minLength} min={0} placeholder="0" onChange={(v) => onChange({ minLength: v })} />
                </label>
                <label>
                  <span className="lbl">Max length</span>
                  <NumberInput
                    value={field.maxLength}
                    min={1}
                    placeholder={field.type === 'text' ? '500' : '5000'}
                    onChange={(v) => onChange({ maxLength: v })}
                  />
                </label>
              </>
            )}
            {field.type === 'number' && (
              <>
                <label>
                  <span className="lbl">Minimum</span>
                  <NumberInput value={field.min} placeholder="No limit" onChange={(v) => onChange({ min: v })} />
                </label>
                <label>
                  <span className="lbl">Maximum</span>
                  <NumberInput value={field.max} placeholder="No limit" onChange={(v) => onChange({ max: v })} />
                </label>
              </>
            )}
            {field.type === 'date' && (
              <label className="span-2">
                <span className="lbl">Allowed dates</span>
                <select
                  className="input"
                  value={field.dateRule ?? ''}
                  onChange={(e) => onChange({ dateRule: (e.target.value || undefined) as FormField['dateRule'] })}
                >
                  <option value="">Any date</option>
                  <option value="past">Past only (e.g. date of birth)</option>
                  <option value="future">Future only (e.g. visit date)</option>
                </select>
              </label>
            )}
          </div>
        </details>
      )}

      {errors && errors.length > 0 && (
        <ul className="field-errors">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
