/*!
 * FormFlow embeddable form widget.
 *
 * Usage on any verified website:
 *   <div data-formflow="FORM_KEY"></div>
 *   <script src="https://YOUR-API/widget.js" async></script>
 *
 * Optional attributes on the div:
 *   data-hide-title="true"     hide the form name
 * Theme with CSS variables on the div, e.g.  [data-formflow] { --ff-primary: #e11d48; }
 * Events (bubble from the div): "formflow:submit"
 * For SPAs: call window.FormFlow.mount() after inserting new divs.
 *
 * Renders inside a Shadow DOM so the host site's CSS can't break it and vice versa.
 * All user-provided text is inserted with textContent (never innerHTML), so it is XSS-safe.
 */
(function () {
  'use strict';

  if (window.FormFlow && window.FormFlow.__loaded) {
    window.FormFlow.mount();
    return;
  }

  var currentScript =
    document.currentScript || document.querySelector('script[src*="/widget.js"]');
  var API_BASE = '';
  try {
    API_BASE = new URL(currentScript.src).origin;
  } catch (e) {
    console.error('[FormFlow] Could not determine API URL from script src.');
    return;
  }

  var INPUT_TYPES = { text: 'text', email: 'email', phone: 'tel', number: 'number', date: 'date' };
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var PHONE_RE = /^\+?[0-9][0-9\s\-().]{5,19}$/;

  var STYLES = [
    ':host{display:block;--ff-primary:#4f46e5;--ff-primary-text:#fff;--ff-text:#111827;--ff-muted:#6b7280;',
    '--ff-border:#d1d5db;--ff-bg:#fff;--ff-error:#dc2626;--ff-radius:10px;',
    '--ff-font:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;}',
    '*{box-sizing:border-box}',
    '.ff{font-family:var(--ff-font);color:var(--ff-text);background:var(--ff-bg);font-size:15px;line-height:1.5;max-width:560px}',
    '.ff-title{font-size:20px;font-weight:650;margin:0 0 16px}',
    '.ff-field{margin:0 0 14px;border:0;padding:0}',
    '.ff-label{display:block;font-weight:550;margin:0 0 6px;font-size:14px}',
    '.ff-req{color:var(--ff-error);margin-left:2px}',
    '.ff-input{width:100%;font:inherit;color:inherit;background:#fff;border:1px solid var(--ff-border);border-radius:var(--ff-radius);padding:10px 12px;outline:none;transition:border-color .15s,box-shadow .15s}',
    '.ff-input:focus{border-color:var(--ff-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--ff-primary) 20%,transparent)}',
    'textarea.ff-input{min-height:96px;resize:vertical}',
    '.ff-invalid .ff-input{border-color:var(--ff-error)}',
    '.ff-choice{display:flex;align-items:center;gap:8px;margin:4px 0;cursor:pointer;font-size:14px}',
    '.ff-choice input{width:16px;height:16px;accent-color:var(--ff-primary);margin:0}',
    '.ff-error{color:var(--ff-error);font-size:13px;margin-top:4px;min-height:0}',
    '.ff-error:empty{display:none}',
    '.ff-btn{font:inherit;font-weight:600;background:var(--ff-primary);color:var(--ff-primary-text);border:0;border-radius:var(--ff-radius);padding:11px 20px;cursor:pointer;width:100%;transition:opacity .15s}',
    '.ff-btn:hover{opacity:.92}.ff-btn:disabled{opacity:.6;cursor:wait}',
    '.ff-form-error{color:var(--ff-error);font-size:14px;margin:10px 0 0}',
    '.ff-form-error:empty{display:none}',
    '.ff-status{color:var(--ff-muted);padding:12px 0}',
    '.ff-success{padding:20px;border-radius:var(--ff-radius);background:#ecfdf5;color:#065f46;font-weight:500}',
    '.ff-closed{padding:20px;border-radius:var(--ff-radius);background:#f3f4f6;color:#374151}',
    '.ff-hp{position:absolute!important;left:-10000px!important;width:1px;height:1px;overflow:hidden}',
    '.ff-captcha-wrap{margin:0 0 14px}',
    '.ff-captcha{display:flex;align-items:center;gap:12px;border:1px solid var(--ff-border);border-radius:var(--ff-radius);background:#f9fafb;padding:10px 12px}',
    '.ff-captcha-wrap.ff-invalid .ff-captcha{border-color:var(--ff-error)}',
    '.ff-check{flex:none;width:24px;height:24px;margin:0;padding:0;border:2px solid #9ca3af;border-radius:6px;background:#fff;color:#fff;cursor:pointer;display:grid;place-items:center;font:700 15px/1 var(--ff-font);transition:background .15s,border-color .15s}',
    '.ff-check:focus-visible{outline:2px solid var(--ff-primary);outline-offset:2px}',
    '.ff-check[aria-checked="true"]{background:#16a34a;border-color:#16a34a;cursor:default}',
    '.ff-check.ff-busy{border-color:#d1d5db;border-top-color:var(--ff-primary);border-radius:50%;animation:ff-spin .7s linear infinite}',
    '@keyframes ff-spin{to{transform:rotate(360deg)}}',
    '@media (prefers-reduced-motion:reduce){.ff-check.ff-busy{animation:none}}',
    '.ff-captcha-text{flex:1;font-size:14px;font-weight:550;cursor:pointer;user-select:none}',
    '.ff-captcha-note{display:flex;align-items:center;gap:4px;font-size:12px;color:var(--ff-muted);white-space:nowrap}',
    '.ff-captcha-note svg{width:14px;height:14px;color:#16a34a}',
  ].join('');

  function h(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, k) || attrs[k] == null || attrs[k] === false) continue;
        if (k === 'text') node.textContent = attrs[k];
        else if (k === 'class') node.className = attrs[k];
        else node.setAttribute(k, attrs[k] === true ? '' : String(attrs[k]));
      }
    }
    (children || []).forEach(function (c) {
      if (c) node.appendChild(c);
    });
    return node;
  }

  function shieldIcon() {
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS(NS, 'path');
    path.setAttribute('fill', 'currentColor');
    path.setAttribute('d', 'M12 2 4 5v6c0 5.2 3.4 9.9 8 11 4.6-1.1 8-5.8 8-11V5l-8-3Zm-1.2 14.2-3.5-3.5 1.4-1.4 2.1 2.1 4.9-4.9 1.4 1.4-6.3 6.3Z');
    svg.appendChild(path);
    return svg;
  }

  function parseResponse(res) {
    return res
      .json()
      .catch(function () {
        return {};
      })
      .then(function (body) {
        if (!res.ok) {
          var err = new Error(body.error || 'Request failed (' + res.status + ')');
          err.body = body;
          throw err;
        }
        return body;
      });
  }

  function friendlyError(err) {
    if (err instanceof TypeError) return 'Unable to reach the form server. Please check your connection and try again.';
    return err.message || 'Something went wrong. Please try again.';
  }

  function renderStatus(container, text) {
    container.textContent = '';
    container.appendChild(h('div', { class: 'ff-status', role: 'status', text: text }));
  }

  function buildControl(field, inputId) {
    var common = { id: inputId, name: field.id, class: 'ff-input', 'aria-describedby': inputId + '-err' };
    if (field.required) common['aria-required'] = 'true';

    if (field.type === 'textarea') {
      return h(
        'textarea',
        Object.assign({ placeholder: field.placeholder, maxlength: field.maxLength || 5000, minlength: field.minLength, rows: 4 }, common),
      );
    }
    if (field.type === 'select') {
      var opts = [h('option', { value: '', text: field.placeholder || 'Select…' })];
      field.options.forEach(function (o) {
        opts.push(h('option', { value: o, text: o }));
      });
      return h('select', common, opts);
    }
    if (field.type === 'radio' || field.type === 'checkbox') {
      var group = h('div', { role: field.type === 'radio' ? 'radiogroup' : 'group', 'aria-labelledby': inputId + '-label', id: inputId });
      field.options.forEach(function (o) {
        group.appendChild(
          h('label', { class: 'ff-choice' }, [
            h('input', { type: field.type, name: field.id, value: o }),
            h('span', { text: o }),
          ]),
        );
      });
      return group;
    }
    var autocomplete = field.type === 'email' ? 'email' : field.type === 'phone' ? 'tel' : /name/.test(field.id) ? 'name' : 'on';
    var numericPattern = field.pattern === 'digits' || field.pattern === 'in_pincode';
    return h(
      'input',
      Object.assign(
        {
          type: INPUT_TYPES[field.type] || 'text',
          placeholder: field.placeholder,
          maxlength: field.type === 'text' ? field.maxLength || 500 : null,
          minlength: field.type === 'text' ? field.minLength : null,
          min: field.type === 'number' ? field.min : field.dateRule === 'future' ? isoDay(0) : null,
          max: field.type === 'number' ? field.max : field.dateRule === 'past' ? isoDay(0) : null,
          autocomplete: autocomplete,
          inputmode: field.type === 'phone' ? 'tel' : numericPattern ? 'numeric' : null,
          autocapitalize: field.pattern === 'pan' ? 'characters' : null,
        },
        common,
      ),
    );
  }

  function isoDay(offsetDays) {
    var d = new Date(Date.now() + offsetDays * 86400000);
    var m = d.getMonth() + 1;
    var day = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
  }

  var regexCache = {};
  function patternRegex(field) {
    if (!field.patternSource) return null;
    var key = field.patternFlags + '/' + field.patternSource;
    if (!(key in regexCache)) {
      try {
        regexCache[key] = new RegExp(field.patternSource, field.patternFlags || '');
      } catch (e) {
        regexCache[key] = null; // very old browser without \p{L}: the server still validates
      }
    }
    return regexCache[key];
  }

  function readValue(formEl, field) {
    if (field.type === 'checkbox') {
      return Array.prototype.slice
        .call(formEl.querySelectorAll('input[name="' + field.id + '"]:checked'))
        .map(function (i) {
          return i.value;
        });
    }
    if (field.type === 'radio') {
      var checked = formEl.querySelector('input[name="' + field.id + '"]:checked');
      return checked ? checked.value : '';
    }
    var el = formEl.querySelector('[name="' + field.id + '"]');
    return el ? el.value.trim() : '';
  }

  /** Mirrors the server's rules for instant feedback. The server remains the source of truth. */
  function clientValidate(field, value) {
    var empty = value === '' || (Array.isArray(value) && value.length === 0);
    if (empty) return field.required ? 'This field is required' : null;
    if (field.type === 'email' && !EMAIL_RE.test(value)) return 'Enter a valid email address';
    if (field.minLength && value.length < field.minLength) return 'Enter at least ' + field.minLength + ' characters';
    if (field.maxLength && value.length > field.maxLength) return 'Keep it under ' + field.maxLength + ' characters';
    var re = patternRegex(field);
    if (re && !re.test(value)) return field.patternMessage;
    if (field.type === 'phone' && !re && !PHONE_RE.test(value)) return 'Enter a valid phone number';
    if (field.type === 'number') {
      var n = Number(value);
      if (!isFinite(n)) return 'Enter a valid number';
      if (field.min != null && n < field.min) return 'Must be at least ' + field.min;
      if (field.max != null && n > field.max) return 'Must be at most ' + field.max;
    }
    if (field.type === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'Enter a valid date';
      if (field.dateRule === 'past' && value > isoDay(1)) return 'Date must be in the past';
      if (field.dateRule === 'future' && value < isoDay(-1)) return 'Date must be in the future';
    }
    return null;
  }

  // ---- Invisible captcha (proof of work). The server sends a challenge (the form token) and a difficulty;
  // we find n so that SHA-256("<token>:<n>") starts with that many zero bits. See server/src/lib/captcha.ts.
  var SHA_K = new Int32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  var SHA_W = new Int32Array(64);

  /** SHA-256 compression of one 64-byte block (16 big-endian words at m[off..]) into state h (8 words). */
  function shaBlock(h, m, off) {
    var w = SHA_W, i, x, y;
    for (i = 0; i < 16; i++) w[i] = m[off + i];
    for (i = 16; i < 64; i++) {
      x = w[i - 15];
      y = w[i - 2];
      w[i] = (w[i - 16] + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + w[i - 7] +
        (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10))) | 0;
    }
    var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], k = h[7], t1, t2;
    for (i = 0; i < 64; i++) {
      t1 = (k + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + SHA_K[i] + w[i]) | 0;
      t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      k = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
    h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + k) | 0;
  }

  /**
   * Returns hashHead(n) = first 32 bits of SHA-256(prefix + n) for an ASCII prefix.
   * Whole 64-byte blocks of the prefix are hashed once up front, so each try only hashes the tail.
   */
  function shaHeadFor(prefix) {
    var full = prefix.length >> 6;
    var mid = new Int32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    var pm = new Int32Array(16), i, j;
    for (j = 0; j < full; j++) {
      pm.fill(0);
      for (i = 0; i < 64; i++) pm[i >> 2] |= (prefix.charCodeAt(j * 64 + i) & 0xff) << (24 - (i & 3) * 8);
      shaBlock(mid, pm, 0);
    }
    var rest = prefix.slice(full * 64);
    var st = new Int32Array(8);
    var m = new Int32Array(32);
    return function (n) {
      var tail = rest + n;
      var len = tail.length;
      var blocks = len + 9 > 64 ? 2 : 1;
      m.fill(0);
      for (i = 0; i < len; i++) m[i >> 2] |= (tail.charCodeAt(i) & 0xff) << (24 - (i & 3) * 8);
      m[len >> 2] |= 0x80 << (24 - (len & 3) * 8);
      m[blocks * 16 - 1] = (full * 64 + len) * 8;
      st.set(mid);
      shaBlock(st, m, 0);
      if (blocks === 2) shaBlock(st, m, 16);
      return st[0] >>> 0;
    };
  }

  /** Searches in short slices so the page never freezes. Resolves with the answer as a string. */
  function solveCaptcha(challenge, bits) {
    return new Promise(function (resolve) {
      var head = shaHeadFor(challenge + ':');
      var shift = 32 - bits;
      var n = 0;
      (function slice() {
        var until = Date.now() + 12;
        do {
          for (var i = 0; i < 1000; i++, n++) {
            if (head(n) >>> shift === 0) return resolve(String(n));
          }
        } while (Date.now() < until);
        setTimeout(slice, 0);
      })();
    });
  }

  function renderForm(container, host, key, form) {
    container.textContent = '';
    var refs = {};

    // Start the invisible captcha right away; it is done long before a person finishes typing.
    var captchaAnswer;
    var startCaptcha = function () {
      captchaAnswer = form.captcha ? solveCaptcha(form.token, form.captcha.bits) : Promise.resolve(null);
    };
    startCaptcha();
    var formEl = h('form', { class: 'ff-form', novalidate: true });

    if (host.getAttribute('data-hide-title') !== 'true') {
      container.appendChild(h('h3', { class: 'ff-title', text: form.name }));
    }

    form.fields.forEach(function (field) {
      var inputId = 'ff-' + field.id;
      var isGroup = field.type === 'radio' || field.type === 'checkbox';
      var label = h(isGroup ? 'div' : 'label', { class: 'ff-label', id: inputId + '-label', for: isGroup ? null : inputId }, [
        document.createTextNode(field.label),
        field.required ? h('span', { class: 'ff-req', 'aria-hidden': 'true', text: '*' }) : null,
      ]);
      var error = h('div', { class: 'ff-error', id: inputId + '-err', 'aria-live': 'polite' });
      var wrap = h('div', { class: 'ff-field' }, [label, buildControl(field, inputId), error]);
      refs[field.id] = { wrap: wrap, error: error };
      formEl.appendChild(wrap);
    });

    // Honeypot: invisible to humans, bots tend to fill it.
    formEl.appendChild(
      h('div', { class: 'ff-hp', 'aria-hidden': 'true' }, [
        h('input', { type: 'text', name: '_hp', tabindex: '-1', autocomplete: 'off' }),
      ]),
    );

    // "I'm not a robot" tick (the form owner can change the text, or choose the invisible style). The real check is the proof of work already running in the background;
    // by the time a person ticks the box it is usually done, so the tick is instant.
    var captchaUi = form.captcha && form.captcha.style !== 'invisible' ? buildCaptchaBox(form.captcha.label || "I'm not a robot") : null;
    if (captchaUi) formEl.appendChild(captchaUi.wrap);

    function buildCaptchaBox(label) {
      var ui = { checked: false, busy: false };
      ui.check = h('button', {
        type: 'button',
        class: 'ff-check',
        role: 'checkbox',
        'aria-checked': 'false',
        'aria-labelledby': 'ff-captcha-text',
        'aria-describedby': 'ff-captcha-err',
      });
      ui.text = h('span', { class: 'ff-captcha-text', id: 'ff-captcha-text', text: label });
      ui.error = h('div', { class: 'ff-error', id: 'ff-captcha-err', 'aria-live': 'polite' });
      var note = h('span', { class: 'ff-captcha-note' }, [shieldIcon(), document.createTextNode('Spam protected')]);
      ui.wrap = h('div', { class: 'ff-captcha-wrap' }, [h('div', { class: 'ff-captcha' }, [ui.check, ui.text, note]), ui.error]);
      ui.setError = function (message) {
        ui.error.textContent = message || '';
        ui.wrap.classList.toggle('ff-invalid', !!message);
      };
      var tick = function () {
        if (ui.checked || ui.busy) return;
        ui.busy = true;
        ui.setError('');
        ui.check.classList.add('ff-busy');
        ui.check.setAttribute('aria-busy', 'true');
        ui.text.textContent = 'Verifying\u2026';
        var atLeast = new Promise(function (resolve) {
          setTimeout(resolve, 400);
        });
        Promise.all([captchaAnswer, atLeast]).then(function () {
          ui.busy = false;
          ui.checked = true;
          ui.check.classList.remove('ff-busy');
          ui.check.removeAttribute('aria-busy');
          ui.check.setAttribute('aria-checked', 'true');
          ui.check.textContent = '\u2713';
          ui.text.textContent = 'Verified';
          ui.setError('');
        });
      };
      ui.check.addEventListener('click', tick);
      ui.text.addEventListener('click', tick);
      return ui;
    }

    var button = h('button', { type: 'submit', class: 'ff-btn', text: form.submitLabel || 'Submit' });
    var formError = h('div', { class: 'ff-form-error', role: 'alert' });
    formEl.appendChild(button);
    formEl.appendChild(formError);
    container.appendChild(formEl);

    function setFieldError(id, message) {
      var ref = refs[id];
      if (!ref) return false;
      ref.error.textContent = message || '';
      ref.wrap.classList.toggle('ff-invalid', !!message);
      var control = ref.wrap.querySelector('input,select,textarea');
      if (control) control.setAttribute('aria-invalid', message ? 'true' : 'false');
      return true;
    }

    // Live validation: check a field when the user leaves it, then re-check as they fix it.
    form.fields.forEach(function (field) {
      var ref = refs[field.id];
      var validateNow = function () {
        setFieldError(field.id, clientValidate(field, readValue(formEl, field)));
      };
      ref.wrap.addEventListener('focusout', function (e) {
        if (!ref.wrap.contains(e.relatedTarget)) {
          ref.touched = true;
          validateNow();
        }
      });
      ref.wrap.addEventListener('input', function () {
        if (ref.touched || ref.wrap.classList.contains('ff-invalid')) validateNow();
      });
      ref.wrap.addEventListener('change', function () {
        if (field.type === 'radio' || field.type === 'checkbox' || field.type === 'select') validateNow();
      });
    });

    // Tell the owner's analytics once that someone started filling the form (for "incomplete" counts).
    var startSent = false;
    var reportStart = function () {
      if (startSent) return;
      startSent = true;
      try {
        fetch(API_BASE + '/api/public/forms/' + encodeURIComponent(key) + '/events', {
          method: 'POST',
          credentials: 'omit',
          keepalive: true,
          referrerPolicy: 'strict-origin-when-cross-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'start' }),
        }).catch(function () {});
      } catch (e) {}
    };
    formEl.addEventListener('input', reportStart);
    formEl.addEventListener('change', reportStart);

    formEl.addEventListener('submit', function (event) {
      event.preventDefault();
      formError.textContent = '';
      var payload = {};
      var firstInvalid = null;

      form.fields.forEach(function (field) {
        var value = readValue(formEl, field);
        var msg = clientValidate(field, value);
        setFieldError(field.id, msg);
        if (msg && !firstInvalid) firstInvalid = field.id;
        payload[field.id] = value;
      });
      payload._hp = formEl.querySelector('input[name="_hp"]').value;
      payload._meta = leadMeta();

      // Still verifying is fine: sending waits for the answer anyway.
      var captchaMissing = !!captchaUi && !captchaUi.checked && !captchaUi.busy;
      if (captchaUi) captchaUi.setError(captchaMissing ? 'Please tick the box to continue' : '');

      if (firstInvalid) {
        var target = refs[firstInvalid].wrap.querySelector('input,select,textarea');
        if (target) target.focus();
        return;
      }
      if (captchaMissing) {
        captchaUi.check.focus();
        return;
      }

      button.disabled = true;
      var originalLabel = button.textContent;
      button.textContent = 'Submitting…';

      var send = function () {
        return captchaAnswer.then(function (answer) {
          payload._t = form.token;
          if (answer) payload._pow = answer;
          else delete payload._pow;
          return fetch(API_BASE + '/api/public/forms/' + encodeURIComponent(key) + '/submissions', {
            method: 'POST',
            credentials: 'omit',
            referrerPolicy: 'strict-origin-when-cross-origin',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(payload),
          }).then(parseResponse);
        });
      };

      send()
        .catch(function (err) {
          // Page left open for a long time (or the captcha setting changed): get a fresh token and retry once.
          var code = err.body && err.body.details && err.body.details.code;
          if (code === 'form_expired' || code === 'captcha_failed') {
            return loadForm(key).then(function (fresh) {
              if (fresh.closed) throw new Error(fresh.message);
              form.token = fresh.token;
              form.captcha = fresh.captcha;
              startCaptcha();
              return send();
            });
          }
          throw err;
        })
        .then(function (body) {
          container.textContent = '';
          container.appendChild(h('div', { class: 'ff-success', role: 'status', text: body.message || form.successMessage }));
          host.dispatchEvent(new CustomEvent('formflow:submit', { bubbles: true, detail: { formKey: key } }));
        })
        .catch(function (err) {
          button.disabled = false;
          button.textContent = originalLabel;
          var fieldErrors = err.body && err.body.details && err.body.details.fields;
          if (fieldErrors) {
            var unmatched = [];
            Object.keys(fieldErrors).forEach(function (id) {
              if (!setFieldError(id, fieldErrors[id])) unmatched.push(fieldErrors[id]);
            });
            formError.textContent = unmatched.length ? unmatched.join(' ') : err.message;
          } else {
            formError.textContent = friendlyError(err);
          }
        });
    });
  }

  function loadForm(key) {
    return fetch(API_BASE + '/api/public/forms/' + encodeURIComponent(key), {
      credentials: 'omit',
      referrerPolicy: 'strict-origin-when-cross-origin',
      headers: { Accept: 'application/json' },
    }).then(parseResponse);
  }

  /** Lead source from the host page: UTM tags in its URL, the page itself, and where the visitor came from. */
  function leadMeta() {
    var meta = {};
    try {
      var params = new URLSearchParams(window.location.search);
      ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'].forEach(function (k) {
        var v = params.get(k);
        if (v) meta[k] = v.slice(0, 200);
      });
      meta.pageUrl = window.location.origin + window.location.pathname;
      if (document.referrer) meta.referrer = document.referrer.slice(0, 1000);
    } catch (e) {
      /* tracking is best-effort */
    }
    return meta;
  }

  function mount(host) {
    var key = host.getAttribute('data-formflow');
    if (!key || host.getAttribute('data-ff-mounted')) return;
    host.setAttribute('data-ff-mounted', '1');

    var root = host.shadowRoot || host.attachShadow({ mode: 'open' });
    root.textContent = '';
    root.appendChild(h('style', { text: STYLES }));
    var container = h('div', { class: 'ff' });
    root.appendChild(container);
    renderStatus(container, 'Loading form…');

    loadForm(key)
      .then(function (form) {
        if (form.closed) {
          var text = form.message;
          if (form.opensAt) text += ' It opens on ' + new Date(form.opensAt).toLocaleString() + '.';
          container.textContent = '';
          if (host.getAttribute('data-hide-title') !== 'true') container.appendChild(h('h3', { class: 'ff-title', text: form.name }));
          container.appendChild(h('div', { class: 'ff-closed', role: 'status', text: text }));
          return;
        }
        renderForm(container, host, key, form);
      })
      .catch(function (err) {
        renderStatus(container, friendlyError(err));
        console.warn('[FormFlow]', err.message);
      });
  }

  function mountAll() {
    var nodes = document.querySelectorAll('[data-formflow]');
    for (var i = 0; i < nodes.length; i++) mount(nodes[i]);
  }

  // Shorthand: <script src=".../widget.js" data-form="KEY"></script> renders right where the script tag is.
  var inlineKey = currentScript.getAttribute('data-form');
  if (inlineKey && currentScript.parentNode) {
    var slot = document.createElement('div');
    slot.setAttribute('data-formflow', inlineKey);
    currentScript.parentNode.insertBefore(slot, currentScript.nextSibling);
  }

  window.FormFlow = { mount: mountAll, __loaded: true };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountAll);
  else mountAll();
})();
