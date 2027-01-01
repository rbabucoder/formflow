import { DEFAULT_CAPTCHA_LABEL, type FormField } from '../types';

interface Props {
  name: string;
  fields: FormField[];
  submitLabel: string;
  /** Text of the tick box the widget adds when spam protection uses the checkbox style; omit for none */
  captchaLabel?: string | null;
}

/** Visual preview that mirrors the embedded widget's layout. Not submittable. */
export function FormPreview({ name, fields, submitLabel, captchaLabel }: Props) {
  return (
    <form className="preview" onSubmit={(e) => e.preventDefault()}>
      <h3 className="preview-title">{name || 'Untitled form'}</h3>
      {fields.map((f, i) => {
        const id = `pv-${i}`;
        const options = (f.options ?? []).map((o) => o.trim()).filter(Boolean);
        return (
          <div className="preview-field" key={i}>
            <label className="preview-label" htmlFor={id}>
              {f.label || <span className="muted">Untitled field</span>}
              {f.required && <span className="req">*</span>}
            </label>
            {f.type === 'textarea' ? (
              <textarea id={id} className="input" placeholder={f.placeholder} rows={3} />
            ) : f.type === 'select' ? (
              <select id={id} className="input" defaultValue="">
                <option value="">{f.placeholder || 'Select…'}</option>
                {options.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            ) : f.type === 'radio' || f.type === 'checkbox' ? (
              <div>
                {options.map((o) => (
                  <label className="choice" key={o}>
                    <input type={f.type} name={id} /> {o}
                  </label>
                ))}
              </div>
            ) : (
              <input
                id={id}
                className="input"
                type={f.type === 'phone' ? 'tel' : f.type}
                placeholder={f.placeholder}
              />
            )}
          </div>
        );
      })}
      {captchaLabel != null && (
        <div className="preview-captcha">
          <span className="preview-check" aria-hidden="true" />
          <span className="preview-captcha-text">{captchaLabel.trim() || DEFAULT_CAPTCHA_LABEL}</span>
          <span className="muted small">🛡 Spam protected</span>
        </div>
      )}
      <button type="submit" className="btn btn-primary btn-block" disabled>
        {submitLabel || 'Submit'}
      </button>
    </form>
  );
}
