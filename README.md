# FormFlow (prototype)

Multi-tenant form builder with an embeddable widget and domain verification, similar in spirit to admission-CRM form tools. A platform admin creates customer companies; each company has its own forms, leads, team and company-defined roles.

1. Sign in (or create a company) and create a form (field types: text, email, phone, number, date, dropdown, single and multiple choice).
2. Add your website's domain and verify it with a DNS TXT record.
3. Paste the embed snippet on your site. Submissions show up in the dashboard and can be exported as CSV.

**Full guide with screenshots:** [docs/FormFlow-Guide.md](docs/FormFlow-Guide.md) (PDF: `docs/FormFlow-Guide.pdf`, rebuild with `npm run docs:pdf`).
**Local testing steps (companies, team, roles, login):** [docs/Testing-Guide.md](docs/Testing-Guide.md) (PDF: `docs/Testing-Guide.pdf`).

## Run locally

Requirements: Node 22+.

```bash
npm install
cp server/.env.example server/.env   # first time only
npm run setup                        # creates the SQLite DB
npm run dev                          # API on :4000, dashboard on :5173
```

Open http://localhost:5173. In development, forms load on `localhost` without domain verification.

Demo account: `demo@formflow.test` / `demo12345` (owner of a demo company and platform admin). On a new database, create the first platform admin with:

```bash
npm run admin:create -w server -- you@example.com "Your Name"   # prints a one-time link to set the password
```

Other commands: `npm test` (API integration tests), `npm run typecheck`, `npm run build`, `npm start` (serves API and built dashboard from one port).

## Embed code

```html
<div data-formflow="FORM_KEY"></div>
<script src="https://YOUR-API-HOST/widget.js" async></script>
```

- Theme: `[data-formflow] { --ff-primary: #e11d48; --ff-radius: 6px; }`
- Hide the title: `data-hide-title="true"`
- Event: `formflow:submit` bubbles from the div
- SPAs: call `window.FormFlow.mount()` after adding the div

## Stack

| Part | Tech |
|---|---|
| API | Node 22, TypeScript, Fastify 5, Zod 4 |
| DB | Prisma 6 with SQLite (switch to PostgreSQL by changing `provider` + `DATABASE_URL`) |
| Dashboard | React 19, Vite, React Router 7 |
| Widget | Dependency-free vanilla JS, rendered in Shadow DOM |

```
server/
  prisma/schema.prisma     data model
  public/widget.js         embeddable widget
  src/routes/              auth, forms, domains, public (widget) endpoints
  src/lib/fields.ts        field definitions + dynamic submission validation
  src/lib/domains.ts       hostname normalization, DNS TXT check, origin check
  test/api.test.ts         integration tests
web/src/                   dashboard (pages/, components/)
```

## Companies, team and roles

- **Three levels.** *Platform admin* (the operator) creates companies, invites their owners, suspends or deletes companies and disables accounts, but has no access to a company's forms or leads. *Companies* (tenants) are fully isolated from each other. *Members* get what their role allows, and one person can belong to several companies and switch between them.
- **Company-defined roles.** Every company starts with Owner, Admin, Editor and Viewer, and can create its own (e.g. Counsellor) from 15 permissions: forms (view, edit, delete), responses (view, export, delete), domains, webhooks, team, roles, company settings and activity log. Managing something implies viewing it.
- **Enforced on the server**, on every route. The dashboard only hides what you can't use. A role can only grant permissions it has itself, only owners can touch the Owner role, and a company always keeps at least one owner.
- **Invitations** by email, valid 7 days, single use, stored hashed. An existing account must sign in to accept, so a link alone never takes over an account. Without SMTP the link is shown to the admin to share.
- **Activity log** per company (forms, exports, deletions, members, roles, invitations, domains, webhooks) and a platform log (sign-ins, lockouts, admin actions).
- **Sign-in security:** password reset by email (1-hour single-use link, signs out everywhere), email verification, 10+ character passwords checked against common passwords and your email/name, lockout after 5 wrong passwords, idle and absolute session expiry, list and sign out your devices.
- **Self sign-up** creates a new company. It is on in development and off in production unless `ALLOW_SIGNUP=true`.

## How domain verification works

- **Three ways to prove ownership** (any one is enough):
  - DNS TXT record `_formflow-verify.example.com` = `formflow-verify=<token>`
  - meta tag `<meta name="formflow-site-verification" content="<token>">` on the homepage
  - file `https://example.com/.well-known/formflow-verify.txt` containing `formflow-verify=<token>`
- **Include subdomains** is a per-domain setting. When it's on, `www.` and `apply.` are covered as well.
- **Re-verification:** verified domains are re-checked every 6 hours (`REVERIFY_INTERVAL_MINUTES`). A failed check marks the domain *At risk*. After 3 failures in a row it is *Revoked* and forms stop loading there.
- **Per-form allowed domains:** a form can be limited to specific domains. If none are picked, it runs on all of the company's verified domains.
- On every widget request, the server checks the browser's `Origin` header against the allowed verified domains. Other sites get a 403 and nothing is stored.

## Validation

- **Field rules:** min/max length, min/max number, past/future dates, and preset formats (letters only, letters and numbers, digits, Indian mobile, PIN code, PAN).
- **Same rules in three places:** the editor flags mistakes before saving, the widget validates as the user types, and the server validates every submission and is the final authority.
- **Formats are presets only.** Users can't enter their own regex, which would let them hang the server (ReDoS).

## Webhooks (form editor → Webhooks, sidebar → Webhooks)

Send responses to a CRM, a Google Sheet (via Apps Script), Zapier/Make, or your own server.

- **Up to 5 webhooks per form.** Each one has its own URL, signing secret, events, format, headers, field mapping and on/off switch.
- **Events:** `submission.created` (new response) and `submission.deleted` (sent from single and bulk deletes, so the CRM can remove the lead too). **Send test** sends a `ping` filled with realistic sample answers.
- **Formats:** JSON (the full event: form, submission, lead source, answers) or form data (`application/x-www-form-urlencoded`, flat keys for PHP `$_POST` and older CRMs).
- **Custom headers**, for example `Authorization: Bearer …` for a CRM API. Headers FormFlow sets itself (Host, Content-Type, `X-FormFlow-*`, etc.) cannot be overridden, and values cannot contain line breaks (no header injection). Values are masked in the delivery log.
- **Field mapping:** rename field ids to the CRM's names (`full_name` → `lead_name`). Mapping and format are applied when a request is sent, so a fix also applies to retries and resends.
- **Signature:** `X-FormFlow-Signature: t=<unix>,v1=<HMAC-SHA256(secret, "t.body")>`, plus `X-FormFlow-Event`, `X-FormFlow-Delivery` (use it to ignore duplicates) and `X-FormFlow-Attempt`. The editor's developer guide has Node.js, PHP and Python code for checking the signature. Secrets can be rotated.
- **Durable queue:** every delivery is stored in the database before the visitor gets a reply, so it survives a crash or restart. A worker polls every 5 s and claims each delivery atomically, so it is never sent twice, even with several server instances.
- **Retries:** any non-2xx response, timeout (10 s) or network error is retried after 30 s, 2 min, 10 min, 1 h and 6 h (6 attempts). `Retry-After` is honoured for 429/503, capped at 1 h. A `410 Gone` response stops deliveries.
- **Auto-disable:** after 10 failed deliveries in a row, or a 410, the webhook switches off and the owner gets an email. Switching it back on resets the counter; **Retry all failed** resends whatever was missed.
- **Delivery log** (sidebar → Webhooks): per-endpoint 7-day success rate, status tabs with counts, filters (form, webhook, event, date), pagination, and live refresh while retries are pending. Click a delivery to see the request headers and body, the response code and body, and each attempt with its error and timing. **Resend** any delivery.
- **Responses page:** select responses → **Resend to webhooks**. The Webhook column shows delivered, failed or pending across all of the form's webhooks.
- The old single webhook URL on a form is moved into the new system automatically at startup, with the same secret, so existing receivers keep working.
- Delivery logs are deleted after `WEBHOOK_LOG_DAYS` (default 30).
- **Local testing:** set `DEV_ALLOW_PRIVATE_FETCH=true` in `server/.env` to send webhooks to `http://localhost:…`. This is never allowed in production.

## Lead management

- **Lead source (UTM):** the widget records `utm_source`, `utm_medium`, `utm_campaign`, `utm_term` and `utm_content` from the host page's URL, plus the page and the referrer. Responses show it as e.g. "google / cpc", and the CSV includes every column. Query strings are stripped from stored URLs because they can contain personal data.
- **Duplicate prevention:** you pick which email, phone or short-text fields must be unique per form. Emails are compared case-insensitively and phones by their last 10 digits. A unique database index makes the check race-free, and only a SHA-256 hash of each value is stored for it. Deleting a response frees its values again.
- **Schedule & limits:** opens-at and closes-at times, a maximum number of responses, and a custom "closed" message. The widget shows that message instead of the form, and the API returns 410.
- **Email alerts:** up to 5 recipients per form are emailed each new response, including its source and campaign. Set `SMTP_URL` to send real emails; without it, development prints them in the server console.

## Responses page (sidebar → Responses)

One place for responses from every form. All state lives in the URL, so a filtered view can be bookmarked or shared and the back button works.

- **Filters:** form, full-text search, date range (Today, 7, 30 or 90 days, or custom dates), source, UTM campaign, website, webhook status. Each filter shows as a removable chip, with "Clear all".
- **Field filters** (when one form is selected): option fields → "is any of"; number and date → range; text → contains, is empty or is not empty.
- **Sorting:** click any column header: Submitted, Form, Source, Website, or any form field. Sorting is natural ("item 2" before "item 10"), and empty values sort last.
- **Pagination:** 10, 25, 50 or 100 rows per page, numbered pages, "Showing x–y of N".
- **Columns:** show or hide field columns, remembered per form in the browser.
- **Export:** CSV (Excel-safe: UTF-8 BOM, formula-injection escaped) or JSON, for all matching rows or only selected rows, optionally only the visible columns. Your current filters and sort order apply.
- **Bulk actions:** select rows (up to 500) → export or delete. Click a row to open a detail panel with every answer and the lead source.
- **API:** `POST /api/responses/query`, `GET /api/responses/facets`, `POST /api/responses/export`, `POST /api/responses/bulk-delete`. Every query is scoped to the active company's forms.
- **Scale:** filters on indexed columns (date, source, campaign, website) are paginated in the database. Field-level filters and sorts scan up to the newest 50,000 matching rows, and the page warns you when that limit is hit.

## Anti-spam

- **Signed form token:** the widget receives an HMAC-signed token when it loads the form, and every submission must carry it. That stops scripts from posting straight to the API without passing the origin check.
- **Expiry and replay:** tokens are tied to their form and expire after 24 hours. When a page has been open too long, the widget fetches a new token and retries automatically.
- **Too-fast filter:** submissions sent less than `FORM_MIN_FILL_SECONDS` (default 2) after load are treated as bots. They get a fake success and nothing is stored, the same as the honeypot field.
- `APP_SECRET` (32+ characters) is required in production.

## Other features

Views and conversion % per form, duplicate form, and search/delete responses.

## Security measures in place

- Passwords hashed with scrypt; login takes the same time whether or not the email exists.
- Sessions are random tokens in `HttpOnly`, `SameSite=Lax` cookies (`Secure` and `__Host-` prefixed in production). Only a SHA-256 of the token is stored. A new token is issued at every sign-in; sessions expire when idle and are all ended on password change or reset.
- CSRF: dashboard API requests that change data must come from the dashboard's own origin.
- Accounts lock after repeated wrong passwords; reset, verification and invite tokens are single-use and stored hashed.
- Every input is validated with Zod. Submissions are validated server-side against the form's own fields, and unknown keys are rejected.
- Rate limits: 300/min global, 10/min on login/register/verify/reset, 5 per 15 min on password-reset emails, 20/min on submissions per IP.
- Honeypot field for bots, Helmet security headers, request body size limits.
- Widget never uses `innerHTML` with user data (XSS-safe) and never sends cookies.
- CSV export neutralizes spreadsheet formula injection.
- **SSRF protection** for every server-side fetch (webhooks, meta/file verification):
  - only https in production, and no credentials allowed in URLs
  - every resolved IP must be public, which blocks localhost, private ranges and cloud metadata (169.254.169.254)
  - the IP is checked inside the socket's own DNS lookup, so DNS rebinding can't swap one in later
  - timeouts and response size caps
  - redirects are followed only between `example.com` and `www.example.com`
- Tenant isolation: every form, domain, response and webhook query is scoped to the active company, and each route checks the role's permission.

## Known limits / next steps for production

- The Origin check stops other **websites** from using your form. It can't stop scripts or bots that forge headers. For that, add CAPTCHA (e.g. Cloudflare Turnstile) to submissions.
- Move to PostgreSQL and a Redis-backed rate limiter when running more than one server instance.
- Webhook deliveries are a durable queue in the database, polled by the server. Domain re-verification still runs on a timer in the server process. At high volume, move both to a dedicated job queue (BullMQ, SQS).
- Views count each widget load and can be inflated by bots. Deduplicate per visitor if the numbers matter.
- Set `SMTP_URL` in production: invitations, password resets and verification links are emailed.
- Next: two-factor authentication, single sign-on, roles limited to specific forms or campuses, ready-made CRM integrations, file uploads, form analytics.
- The `npm audit` warnings left are inside the `prisma` CLI (a dev tool). The runtime dependencies are clean.
