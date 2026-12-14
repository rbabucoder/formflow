# FormFlow: Complete Guide

**Version:** prototype, December 2026  ·  **Stack:** Node 22, Fastify, Prisma, React

FormFlow is a form builder for admission enquiries and lead capture, similar in spirit to admission-CRM form tools. You build a form in the dashboard, verify the website it will run on, and paste a two-line snippet on that site. Every response lands in the dashboard, where you can filter, sort, export and forward it to other systems through webhooks.

It is multi-tenant: as the platform operator you create a company for each customer, and each company manages its own team and decides its own roles.

This guide covers everything that has been built so far, with step-by-step instructions for each part.

---

## 1. Features at a glance

| Area | What you get |
|---|---|
| **Form builder** | 9 field types, reorder with arrows, validation rules, live preview, duplicate form |
| **Embeddable widget** | One snippet, works on any site, isolated in Shadow DOM, themeable, live validation |
| **Domain verification** | DNS TXT, meta tag or file; subdomains; automatic re-checks; per-form allowed domains |
| **Validation everywhere** | Same rules in the editor, the widget and the server; preset formats (Indian mobile, PIN, PAN…) |
| **Lead management** | UTM/source capture, duplicate prevention, schedule and response limits, email alerts |
| **Responses page** | All forms in one place, filters, field filters, sorting, pagination, CSV/JSON export, bulk actions |
| **Webhooks** | Up to 5 per form, JSON or form data, custom headers, field mapping, signed requests, durable retries, delivery log |
| **Anti-spam** | Origin check, signed form token, too-fast filter, honeypot, rate limits |
| **Multi-tenant companies** | Platform admin creates customer companies; each company's data is fully isolated |
| **Team and roles** | Invitations, company-defined roles from 15 permissions, no privilege escalation, activity log |
| **Sign-in security** | Password reset, email verification, lockout after wrong passwords, session list and sign-out everywhere |
| **Security** | scrypt passwords, HttpOnly sessions, CSRF origin check, SSRF protection, XSS-safe widget, CSV-injection safe export |

---

## 2. Quick start (run it on your computer)

**Requirements:** Node.js 22 or newer.

**Step 1.** Open a terminal in the project folder (`e:\test-backend`) and install packages:

```bash
npm install
```

**Step 2.** Create the settings file (first time only):

```bash
cp server/.env.example server/.env
```

**Step 3.** Create the database:

```bash
npm run setup
```

**Step 4.** Start the API and the dashboard together:

```bash
npm run dev
```

- Dashboard: **http://localhost:5173**
- API and widget script: **http://localhost:4000**

**Step 5.** Open the dashboard and sign up (this creates your own company, with you as Owner). The local demo database also has a demo account, which is also a platform admin: `demo@formflow.test` / `demo12345`.

On a fresh database, create the first platform admin with `npm run admin:create -w server -- you@example.com "Your Name"` (see section 3).

**Other commands**

| Command | What it does |
|---|---|
| `npm test` | Runs the 88 API integration tests (uses a separate `test.db`) |
| `npm run admin:create -w server -- <email> [name]` | Creates or promotes a platform admin |
| `npm run typecheck` | Type-checks server and dashboard |
| `npm run build` | Builds the dashboard and compiles the server |
| `npm start` | Serves the API and the built dashboard from one port (production style) |

> In development, forms load on `localhost` pages without domain verification (`ALLOW_LOCALHOST_ORIGINS=true`). Never enable that in production.

---

## 3. Companies, team and roles (multi-tenant)

FormFlow is multi-tenant. Three levels:

| Level | Who | What they can do |
|---|---|---|
| **Platform admin** | You (the FormFlow operator) | Create customer companies, invite each company's owner, suspend or delete companies, disable accounts, send password resets. Platform admins do **not** see a company's forms or leads. |
| **Company (tenant)** | Each customer, e.g. a school or university | Has its own forms, responses, domains, webhooks, team and roles. One company can never see another company's data. |
| **Member** | People inside a company | Can do exactly what their **role** allows. One person can belong to several companies and switch between them. |

### Step 1: Create the first platform admin

Run this once on the server (it never prints or asks for a password):

```bash
npm run admin:create -w server -- you@yourcompany.com "Your Name"
```

- **New email:** the account is created and the command prints a one-time link (valid 1 hour) to set the password.
- **Existing account:** it is promoted to platform admin and keeps its password.

In the local demo database, `demo@formflow.test` is already a platform admin.

### Step 2: Create a customer company

Sidebar → **Platform admin** → **+ New company**. Enter the company name and the owner's email.

![Platform admin: companies](images/23-platform-admin.png)

- The company starts with four roles: **Owner**, **Admin**, **Editor**, **Viewer**.
- The owner gets an invitation email, opens the link and sets their own password.
- Without `SMTP_URL`, the invitation link is shown on screen so you can send it yourself.

Click a company to see its members and pending invitations, re-invite an owner, **suspend** it (members are locked out and its forms stop accepting responses) or **delete** it permanently (you must type the company name).

![Company details](images/24-admin-company.png)

> **Self sign-up.** In development anyone can create a company on the sign-up page. In production that is off by default (`ALLOW_SIGNUP`), so only platform admins create companies.

### Step 3: The company owner invites their team

Sidebar → **Team** → enter one or more emails, pick a role → **Send invite**.

![Team page](images/18-team.png)

- The person opens the link, enters their name and a password, and joins. An email address that already has an account must sign in first, so an invite link alone can never take over an account.
- Invitations expire after 7 days (`INVITE_TTL_DAYS`). **Resend** or **Renew** creates a new link; **Cancel** revokes it.
- Change someone's role with the dropdown, or **Remove** them. Their access ends on their next click.

![Accepting an invitation](images/21-invite.png)

### Step 4: The company creates its own roles

Sidebar → **Roles**. Each company decides its own roles, such as *Counsellor*, *Campus admin* or *Marketing*.

![Roles](images/19-roles.png)

Click **+ New role** (or **Edit** / **Duplicate**), name it and tick permissions:

| Group | Permissions |
|---|---|
| Forms | View forms · Create and edit forms · Delete forms |
| Responses | View responses · Export responses · Delete responses |
| Domains | View domains · Manage domains |
| Webhooks | View webhooks · Manage webhooks |
| Team | View team · Manage team (invite, remove, change roles) · Manage roles |
| Company | Company settings · View activity log |

![Role editor](images/20-role-editor.png)

Rules the server enforces on every request (the dashboard just hides what you can't use):

- **Managing implies viewing.** Ticking *Export responses* also gives *View responses* and *View forms*.
- **No privilege escalation.** You can only grant permissions you have yourself. You can't change the role of, or remove, someone whose role has permissions you lack. Only owners can make someone an owner.
- **Owner is fixed.** It always has every permission and can't be edited or deleted.
- **A company always has an owner.** The last owner can't leave, be removed or be demoted.
- A role in use can't be deleted; move its members to another role first.
- Editing a role takes effect immediately for everyone who has it.
- People who can only *view* webhooks see the signing secret and custom header values masked.

Someone with a read-only role sees forms with every control disabled and a **View only** badge:

![View-only form editor](images/22-view-only.png)

### Step 5: Activity log

Sidebar → **Activity log** (needs *View activity log*). Every change is recorded with who did it, when and from which IP: forms created, edited, published or deleted, exports, deleted responses, members joining or leaving, role changes, invitations, domains and webhooks. Filter by person or by area. Entries are kept for a year (`AUDIT_LOG_DAYS`). Platform admins have their own log under **Platform admin → Activity**, including sign-ins and lockouts.

### Your account and sign-in security

Click your name at the bottom of the sidebar.

![Your account](images/25-account.png)

- **Profile:** change your name.
- **Change password:** needs the current password; every other device is signed out and you get an email.
- **Where you're signed in:** each device with its IP and last activity. Sign out one device, or all others.
- **Forgot password** (sign-in page): emails a single-use link valid for 1 hour. Resetting signs out every session and unlocks a locked account. The answer is the same whether or not the email exists.
- **Email verification:** self sign-up sends a confirmation link; a banner reminds you until it's confirmed. Invited users are verified by accepting the invitation.
- **Password rules:** at least 10 characters, not a commonly used password, and not containing your email or name.
- **Lockout:** 5 wrong passwords in a row lock the account for 15 minutes and send you an email (`LOGIN_MAX_ATTEMPTS`, `LOGIN_LOCK_MINUTES`).
- **Sessions** end after 7 days, or after 72 hours without activity (`SESSION_TTL_DAYS`, `SESSION_IDLE_HOURS`). A disabled account is signed out everywhere at once.

---

## 4. From zero to your first lead

### Step 1: Create a form

1. Sidebar → **Forms** → **+ New form**. A form with sample fields is created.
2. Rename it at the top (for example "Admission Enquiry 2027").
3. Edit, add, reorder (↑ ↓) or remove fields. The live preview on the right updates as you type.

![Forms list with views, responses and conversion](images/01-forms.png)

**Field types:** short text, email, phone, number, long text, dropdown, single choice (radio), multiple choice (checkbox), date.

**Validation rules** (open "Validation rules" under a field):

| Field type | Rules available |
|---|---|
| Text / long text | Min and max length; format preset: letters only, letters and numbers, digits only, PAN, PIN code |
| Phone | Indian mobile number preset (accepts +91, 0, spaces and dashes) |
| Number | Minimum and maximum value |
| Date | Must be in the past or in the future |
| Dropdown / choice | Options list (unique, not empty) |

Formats are presets only. Users cannot type their own regular expressions, which protects the server from regex-based slowdowns (ReDoS).

![Form editor with validation rules and live preview](images/02-editor.png)

The editor checks your form before saving: empty labels, duplicate field ids, min greater than max and so on are listed, and **Save** stays blocked until they are fixed.

### Step 2: Configure settings

Scroll down in the form editor:

- **Submit button label** and **success message** shown after submitting.
- **Where this form can run:** tick specific verified domains, or leave all unticked to allow all of your verified domains.
- **Schedule & limits:** opens at / closes at, maximum number of responses, and the message shown when the form is closed.
- **Duplicate prevention:** choose email, phone or short-text fields that must be unique per form.
- **Email alerts:** up to 5 addresses get an email for every new response.
- **Webhooks:** send responses to other systems (see section 7).

![Schedule, duplicate prevention and email alerts](images/03-lead-settings.png)

Click **Save changes** at the top right.

### Step 3: Verify your domain

Forms only load on websites you have proven you own.

1. Sidebar → **Domains** → type the domain (e.g. `krmangalam.edu.in`) → **Add domain**.
2. Keep **Also allow subdomains** ticked if the form will run on `www.`, `apply.` and so on.
3. Pick **one** verification method and follow the on-screen values:

| Method | What to do |
|---|---|
| **DNS TXT record** (recommended) | At your DNS provider (GoDaddy, Cloudflare, Hostinger…) add a TXT record: name `_formflow-verify`, value `formflow-verify=<token>` |
| **HTML meta tag** | Put `<meta name="formflow-site-verification" content="<token>">` in the `<head>` of your homepage |
| **HTML file** | Upload `/.well-known/formflow-verify.txt` containing `formflow-verify=<token>` |

4. Click **Verify**. If it fails, the result of every method is shown so you can see what is missing. DNS changes can take a few minutes.

![Domain verification with DNS, meta tag and file options](images/04-domains.png)

**After verification**

- Keep the record, tag or file in place. Verified domains are re-checked every 6 hours.
- One failed check marks the domain **At risk**. After 3 failures in a row it is **Revoked** and forms stop loading there.
- On every widget request, the server compares the browser's `Origin` with your allowed, verified domains. Other websites get an error and nothing is saved.

### Step 4: Embed the form on your website

Copy the snippet from the form editor ("Embed on your website") and paste it where the form should appear:

```html
<div data-formflow="YOUR_FORM_KEY"></div>
<script src="https://YOUR-API-HOST/widget.js" async></script>
```

**Options**

- **Theme colours:** `[data-formflow] { --ff-primary: #e11d48; --ff-radius: 6px; }`
- **Hide the title:** add `data-hide-title="true"` to the div.
- **Listen for submissions:** the div fires a `formflow:submit` event.
- **Single-page apps (React, Next.js…):** call `window.FormFlow.mount()` after adding the div.

**Live preview:** in the form editor, click **Open live widget preview** to see the form exactly as visitors will.

### Step 5: Test it

The widget validates while the visitor types and again on submit, with the same rules the server uses:

![Widget showing field errors](images/05-widget-validation.png)

When duplicate prevention is on, a repeat entry is rejected with a message on each matching field:

![Duplicate response blocked](images/07-duplicate-blocked.png)

> **Testing a local HTML file?** Don't open it by double-clicking (`file://…`), because browsers send no `Origin` from files and the form refuses to load. Serve the folder instead, e.g. `npx serve -l 5500`, and open `http://localhost:5500`.

---

## 5. Lead management

### Lead source (UTM tracking)

The widget records `utm_source`, `utm_medium`, `utm_campaign`, `utm_term` and `utm_content` from the page URL, plus the page address and the referrer. Each response shows a readable source such as **google / cpc**, **facebook.com** or **Direct**.

- Example campaign link: `https://www.example.edu/apply?utm_source=google&utm_medium=cpc&utm_campaign=btech-2027`
- Query strings are removed from stored page URLs, because they can contain personal data.

### Duplicate prevention

- Choose which email, phone or short-text fields must be unique.
- Emails are compared case-insensitively. Phones are compared by their last 10 digits, so `+91 98765-43210` equals `09876543210`.
- A unique database index makes this safe even when two people submit at the same moment. Only a SHA-256 hash of each value is stored for the check.
- Deleting a response frees its values again.

### Schedule and limits

- **Opens at / closes at:** outside this window the widget shows your "closed" message instead of the form.
- **Max responses:** the form closes automatically after this many responses.
- Status badges on the Forms list: Active, Paused, Scheduled, Closed, Full.

### Email alerts

- Up to 5 recipients per form receive each new response, including its source and campaign.
- Set `SMTP_URL` in `server/.env` to send real emails. Without it, development prints the emails in the server console.

---

## 6. Responses page

Sidebar → **Responses** shows responses from every form in one place. Everything you choose is kept in the page URL, so you can bookmark or share a filtered view, and the browser's back button works.

![All responses across forms](images/08-responses-all.png)

### Filtering

1. **Form:** "All forms" or one form.
2. **Search:** finds text anywhere in the answers.
3. **Date:** Today, last 7, 30 or 90 days, or a custom range.
4. **Source, Campaign, Website:** lists built from your actual data, with counts.
5. **Webhook status:** delivered, failed, pending or no webhook.
6. **Field filters** (when one form is selected) → click **Field filters**:
   - dropdown and choice fields → "is any of" (tick options)
   - number and date → range (min and max)
   - text → contains, is empty, or is not empty
   - click **Apply filters**

![Field filters panel](images/09-field-filters.png)

Every active filter appears as a chip. Click ✕ on a chip to remove it, or **Clear all**.

![Filtered result with chips and pagination](images/10-filtered.png)

### Sorting and pagination

- Click any column header to sort: Submitted, Form, Source, Website, or any form field. Click again to reverse.
- Sorting is natural ("item 2" before "item 10") and empty values always go last.
- Choose 10, 25, 50 or 100 rows per page, and jump between numbered pages. "Showing 11–20 of 55" shows where you are.
- **Columns** (one form selected): show or hide field columns. Your choice is remembered per form.

### Export

Click **Export** → **CSV** (Excel, Google Sheets) or **JSON** (developers, imports).

- The export uses your current filters and sort order.
- Tick **Only visible columns** to leave out hidden columns.
- CSV files open correctly in Excel, including Hindi and other non-Latin text, and cells that start with `=`, `+`, `-` or `@` are escaped so they can't run as spreadsheet formulas.

### Bulk actions and details

- Tick rows (or the header box for the whole page, up to 500 rows), then use the dark bar to **Export CSV**, **Export JSON**, **Resend to webhooks** or **Delete**.
- Click any row to open the detail panel: every answer, the lead source (UTM values, page URL, referrer), webhook status, and a delete button.

![Selected rows with the bulk action bar](images/11-selection.png)

![Response detail panel](images/12-response-detail.png)

---

## 7. Webhooks

Webhooks send each response to another system automatically: your CRM, a Google Sheet (through Apps Script), Zapier or Make, or your own server.

### Add a webhook

1. Open a form → scroll to **Webhooks** → **+ Add webhook**.
2. Fill in:
   - **Name** (optional), e.g. "Admissions CRM".
   - **Endpoint URL:** must be `https://` in production.
   - **Events:** *New response* (`submission.created`) and/or *Response deleted* (`submission.deleted`).
   - **Payload format:** **JSON** (recommended) or **Form data** (flat key=value, for PHP `$_POST` and older CRMs).
   - **Custom headers** (optional), e.g. `Authorization: Bearer <your CRM key>`.
   - **Field mapping** (optional): rename fields to the CRM's names, e.g. `full_name` → `lead_name`. Leave a box empty to keep the field id.
3. Click **Create webhook**, then **Send test**. A test event with realistic sample answers is sent, and you immediately see the HTTP status, the time taken and the receiver's reply.

![Webhooks on a form, with stats](images/13-form-webhooks.png)

![Webhook editor: events, format, headers, field mapping](images/14-webhook-editor.png)

You can add up to 5 webhooks per form. Each has **Send test**, **Edit**, **Pause / Turn on**, **Log** and delete, plus its 7-day delivered and failed counts.

### What your server receives (JSON format)

```json
{
  "id": "cmx…",
  "event": "submission.created",
  "createdAt": "2026-12-12T10:00:00.000Z",
  "form": { "id": "cmx…", "name": "Admission Enquiry 2027" },
  "submission": {
    "id": "cmx…",
    "createdAt": "2026-12-12T09:59:58.000Z",
    "website": "www.example.edu",
    "source": "google / cpc",
    "campaign": "btech-2027",
    "data": { "lead_name": "Riya Sharma", "email": "riya@mail.com", "program": "MBA" },
    "meta": { "utm_source": "google", "utm_medium": "cpc", "pageUrl": "https://…" }
  }
}
```

In **Form data** format, the answers are top-level keys (`lead_name=Riya+Sharma&email=…`), and system values use an `ff_` prefix (`ff_event`, `ff_form_name`, `ff_submission_id`, `ff_source`…), plus `utm_*`, `page_url` and `referrer`.

**Headers sent with every request**

| Header | Meaning |
|---|---|
| `X-FormFlow-Event` | `submission.created`, `submission.deleted` or `ping` (test) |
| `X-FormFlow-Delivery` | Unique delivery id. Store it to ignore a duplicate if one arrives twice |
| `X-FormFlow-Attempt` | 1 for the first try, 2 for the first retry, … |
| `X-FormFlow-Signature` | `t=<unix time>,v1=<HMAC-SHA256 of "t.body" with your secret>` |

### Verify the signature (recommended)

Each webhook has its own **signing secret** (Edit → Signing secret → Reveal / Copy / Rotate). Your server should recompute the signature over the raw request body and reject requests that don't match or are older than 5 minutes.

**Node.js**

```js
const crypto = require('crypto');
function verifyFormFlow(rawBody, header, secret) {
  const { t, v1 } = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(t + '.' + rawBody).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}
```

**PHP**

```php
$raw = file_get_contents('php://input');
parse_str(str_replace(',', '&', $_SERVER['HTTP_X_FORMFLOW_SIGNATURE'] ?? ''), $sig);
$expected = hash_hmac('sha256', $sig['t'] . '.' . $raw, getenv('FORMFLOW_SECRET'));
if (abs(time() - (int)$sig['t']) > 300 || !hash_equals($expected, $sig['v1'] ?? '')) {
  http_response_code(401); exit;
}
```

The webhook editor's developer guide also has a Python version.

### Retries and failures

- Every delivery is saved in the database **before** the visitor sees "Thank you", so nothing is lost if the server restarts.
- Any non-2xx reply, a timeout (10 seconds) or a network error is retried after **30 s, 2 min, 10 min, 1 h and 6 h** (6 attempts in total).
- If the receiver replies `429` or `503` with a `Retry-After` header, FormFlow waits that long (at most 1 hour).
- A `410 Gone` reply means "stop sending": the delivery fails immediately and the webhook is switched off.
- **Auto-disable:** after 10 failed deliveries in a row the webhook is switched off and the form owner gets an email. Test pings don't count.
- **To recover:** fix the endpoint → **Turn on** (this resets the failure counter) → Webhooks page → **Retry all failed**.

### Delivery log (sidebar → Webhooks)

![Webhooks page: endpoints and delivery log](images/15-webhooks-log.png)

- **Endpoints:** each webhook with its form, status (Active, Paused, Auto-disabled), 7-day delivered and failed counts, success rate and last delivery.
- **Delivery log:** tabs for Delivered, Failed, Retrying and Queued (with counts), filters for form, webhook, event and date, and pagination. The page refreshes itself while retries are pending.
- Click a delivery to see:
  - **Response:** HTTP status, the receiver's reply, time taken
  - **Request:** exact headers (custom header values masked) and body
  - **Attempts:** each try with its time, status and error, and when the next retry is due
- **Resend** any delivery, or **Retry all failed** at once (only active webhooks, up to 500).

![A delivery waiting for its next retry](images/16-delivery-retrying.png)

![The request that was sent, in form-data format](images/17-delivery-request.png)

**From the Responses page:** select responses → **Resend to webhooks**.

**Testing webhooks on your own computer:** set `DEV_ALLOW_PRIVATE_FETCH=true` in `server/.env` and restart, then point a webhook at `http://localhost:<port>/…`. This is never allowed in production.

Delivery logs are kept for 30 days (`WEBHOOK_LOG_DAYS`).

---

## 8. Anti-spam and security

### Anti-spam

| Protection | How it works |
|---|---|
| **Origin check** | Only allowed, verified domains can load and submit the form |
| **Signed form token** | The widget gets an HMAC-signed token when the form loads; every submission must carry it. Tokens are tied to their form and expire after 24 h. The widget refreshes an expired token automatically |
| **Too-fast filter** | Submissions sent within 2 seconds of loading (`FORM_MIN_FILL_SECONDS`) are treated as bots: they get a fake "success" and nothing is saved |
| **Honeypot** | A hidden field that only bots fill in. Same fake success |
| **Rate limits** | 300 requests/min overall, 10/min for login, register and verify, 20/min submissions per IP |

### Security measures

- Passwords hashed with scrypt; login takes the same time whether or not the email exists.
- Sessions use random tokens in `HttpOnly`, `SameSite=Lax` cookies (`Secure` in production). Only a SHA-256 hash of the token is stored.
- Every input is validated with Zod. Submissions are checked against the form's own fields, and unknown keys are rejected.
- The widget never inserts user data as HTML (XSS-safe) and never sends cookies.
- **SSRF protection** for every request the server makes (webhooks, domain verification): https only in production, no passwords in URLs, every resolved IP must be public (blocks localhost, private networks, cloud metadata), checked during the connection itself so DNS rebinding can't bypass it, plus timeouts and size limits.
- Webhook custom headers cannot override protected headers or contain line breaks.
- **Tenant isolation:** every form, domain, response, webhook and delivery query is scoped to the active company, and every route checks the role's permission on the server.
- **CSRF:** besides `SameSite=Lax` cookies, dashboard API requests that change data must come from the dashboard's own origin.
- **Sessions:** a new token on every sign-in, `__Host-` cookie prefix in production, idle and absolute expiry, all sessions ended on password change or reset.
- **Accounts:** lockout after repeated wrong passwords, common-password list, single-use hashed reset and invite tokens, and the same answer for known and unknown emails.
- Every sensitive change is written to the activity log.

---

## 9. Configuration reference (`server/.env`)

| Variable | Default | Meaning |
|---|---|---|
| `NODE_ENV` | development | `production` turns on strict mode (https-only fetches, secure cookies, `APP_SECRET` required) |
| `PORT` / `HOST` | 4000 / 0.0.0.0 | Where the API listens |
| `DATABASE_URL` | `file:./dev.db` | SQLite file. For PostgreSQL change the Prisma provider and use a `postgresql://` URL |
| `PUBLIC_URL` | http://localhost:4000 | Address of the widget script, used in embed codes |
| `ALLOW_LOCALHOST_ORIGINS` | true | Let forms load on localhost without verification. **Never in production** |
| `TRUST_PROXY` | false | Set `true` behind a reverse proxy so client IPs are correct |
| `SESSION_TTL_DAYS` | 7 | Maximum length of a session |
| `SESSION_IDLE_HOURS` | 72 | Sign out after this long without activity (0 = off) |
| `ALLOW_SIGNUP` | on in dev, off in production | Let anyone create a company from the sign-up page |
| `LOGIN_MAX_ATTEMPTS` / `LOGIN_LOCK_MINUTES` | 5 / 15 | Lock an account after this many wrong passwords, for this long |
| `INVITE_TTL_DAYS` | 7 | How long team invitations stay valid |
| `AUDIT_LOG_DAYS` | 365 | Days to keep the activity log |
| `REVERIFY_INTERVAL_MINUTES` | 360 | How often verified domains are re-checked (0 = off) |
| `APP_SECRET` | random (dev) | Signs form tokens. **Required in production**, at least 32 characters |
| `FORM_MIN_FILL_SECONDS` | 2 | Faster submissions are treated as bots |
| `SMTP_URL` / `MAIL_FROM` | not set | Email sending (invitations, password resets, lead alerts). Unset = emails printed in the console and invite links shown on screen. **Set it in production** |
| `DASHBOARD_URL` | localhost:5173 | Link used in emails (defaults to `PUBLIC_URL` in production) |
| `DEV_ALLOW_PRIVATE_FETCH` | false | Dev only: allow webhooks to localhost. Ignored in production |
| `WEBHOOK_LOG_DAYS` | 30 | Days to keep webhook delivery logs |

Generate an `APP_SECRET`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## 10. API reference

All dashboard endpoints need the login cookie and work inside the active company; each needs the matching role permission. The public endpoints are used by the widget.

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/auth/register`, `/login`, `/logout` | Create a company account, sign in, sign out |
| GET | `/api/auth/me` | Current user, active company, role and permissions |
| GET | `/api/auth/config` | Whether sign-up is open, and the permission list |
| POST | `/api/auth/switch-company` | Work in another company you belong to |
| POST | `/api/auth/forgot-password`, `/reset-password` | Password reset by email |
| POST | `/api/auth/verify-email`, `/resend-verification` | Email confirmation |
| PATCH / POST | `/api/auth/profile`, `/change-password` | Own account |
| GET / DELETE / POST | `/api/auth/sessions`, `/sessions/:id`, `/sessions/revoke-others` | Signed-in devices |
| GET / POST | `/api/auth/invites/:token`, `/invites/:token/accept` | Open and accept an invitation |
| GET / PATCH | `/api/company` | Company details / rename |
| POST | `/api/company/leave` | Leave the company |
| GET / PATCH / DELETE | `/api/company/members`, `/members/:id` | Team members, change role, remove |
| GET / POST / DELETE | `/api/company/invites`, `/invites/:id`, `/invites/:id/resend` | Invitations |
| GET / POST / PUT / DELETE | `/api/company/roles`, `/roles/:id` | Company-defined roles |
| GET | `/api/company/audit` | Activity log |
| GET | `/api/admin/stats` | Platform admin: totals |
| GET / POST / PATCH / DELETE | `/api/admin/companies`, `/companies/:id` | Platform admin: companies |
| POST | `/api/admin/companies/:id/invite-owner` | Platform admin: invite an owner |
| GET / PATCH | `/api/admin/users`, `/users/:id` | Platform admin: users (disable, admin rights) |
| POST | `/api/admin/users/:id/unlock`, `/send-reset` | Platform admin: unlock, send reset email |
| GET | `/api/admin/audit` | Platform admin: activity log |
| GET / POST | `/api/forms` | List / create forms |
| GET / PUT / DELETE | `/api/forms/:id` | Read / update / delete a form |
| POST | `/api/forms/:id/duplicate` | Copy a form (starts paused) |
| GET | `/api/forms/meta` | Validation presets for the editor |
| GET / POST | `/api/domains` | List / add domains |
| PATCH / DELETE | `/api/domains/:id` | Change subdomain setting / remove |
| POST | `/api/domains/:id/verify` | Run verification |
| POST | `/api/responses/query` | Filtered, sorted, paginated responses |
| GET | `/api/responses/facets` | Values for the source, campaign and website filters |
| POST | `/api/responses/export` | CSV or JSON download |
| POST | `/api/responses/bulk-delete` | Delete up to 500 responses |
| POST | `/api/responses/resend-webhook` | Resend responses to webhooks |
| GET / POST | `/api/webhooks` | List / create webhooks |
| GET / PUT / DELETE | `/api/webhooks/:id` | Read / update / delete a webhook |
| POST | `/api/webhooks/:id/test` | Send a test ping |
| POST | `/api/webhooks/:id/rotate-secret` | New signing secret |
| GET | `/api/webhooks/deliveries` | Delivery log (filters, pagination, counts) |
| GET | `/api/webhooks/deliveries/:id` | One delivery with request, response and attempts |
| POST | `/api/webhooks/deliveries/:id/redeliver` | Resend one delivery |
| POST | `/api/webhooks/deliveries/retry-failed` | Resend all failed deliveries |
| GET | `/api/public/forms/:key` | Widget: load a form (origin-checked) |
| POST | `/api/public/forms/:key/submissions` | Widget: submit a response |
| GET | `/widget.js` | The embeddable widget script |
| GET | `/api/health` | Health check |

---

## 11. Project structure and technology

| Part | Technology |
|---|---|
| API | Node 22, TypeScript, Fastify 5, Zod 4 |
| Database | Prisma 6 with SQLite (PostgreSQL-ready) |
| Dashboard | React 19, Vite 6, React Router 7 |
| Widget | Plain JavaScript, no dependencies, Shadow DOM |
| Tests | Node's built-in test runner, 88 integration tests |

```
server/
  prisma/schema.prisma      data model (companies, users, roles, members, invites, forms, domains, submissions, webhooks, audit log)
  public/widget.js          embeddable widget
  src/routes/               auth, company (team, roles, invites, activity), admin, forms, domains, public, responses, webhooks
  src/auth.ts               sessions, active company, permission checks
  src/lib/permissions.ts    permission list and default roles
  src/scripts/              create-admin command
  src/lib/                  validation, domains, safe fetching, leads, webhooks queue, CSV
  test/                     integration tests
web/src/
  pages/                    Forms, Form editor, Responses, Webhooks, Domains, Team, Roles, Activity, Company, Account, Platform admin, sign-in pages, Preview
  components/               editor parts, webhook panel, lead settings, layout
docs/                       this guide and its screenshots
```

---

## 12. Troubleshooting

| Problem | Cause and fix |
|---|---|
| Form doesn't appear on my site | The domain isn't verified, or isn't in the form's allowed domains. Check Domains and the form's "Where this form can run" |
| Form doesn't load from a local `.html` file | `file://` pages send no Origin. Serve the folder (`npx serve -l 5500`) and use `http://localhost:5500` |
| "This form has expired. Please reload the page and try again." | The page was open more than 24 hours. The widget normally fetches a new token and retries by itself; if the message still shows, reload the page |
| "A response with this email was already submitted" | Duplicate prevention is on for that field. Delete the old response, or turn the check off |
| Form shows the "closed" message | Outside the schedule, the response limit was reached, or the form is paused |
| Domain shows "At risk" or "Revoked" | The verification record, tag or file was removed or is unreachable. Put it back and click Verify |
| Webhook test fails | Open the delivery in the log: the Response tab shows the receiver's reply and the error. Check the URL, headers and signature code |
| Webhook was switched off | It failed 10 times in a row or replied 410. Fix the endpoint, turn it on, then Retry all failed |
| Webhook to localhost is rejected | Set `DEV_ALLOW_PRIVATE_FETCH=true` in `server/.env` (development only) and restart |
| Emails aren't arriving | `SMTP_URL` isn't set; in development the emails are printed in the server console |
| "Too many failed attempts" when signing in | The account is locked for 15 minutes after 5 wrong passwords. Wait, use Forgot password (it also unlocks), or a platform admin can unlock it |
| Invitation link says invalid or expired | It was used, cancelled or is older than 7 days. Ask an admin to click Resend on the Team page |
| "Sign in as … to accept this invitation" | That email already has an account. Sign in with it, then open the link again |
| A page says "You don't have access" | Your role doesn't include that permission. Ask a company admin to change your role |
| "… is suspended" | A platform admin suspended your company. Contact the platform operator |
| `EPERM` error from Prisma on Windows | The running dev server locks the Prisma engine. Stop `npm run dev`, run the Prisma command, start again |

---

## 13. Known limits and next steps for production

- The Origin check stops other **websites** from using a form, but scripts can forge headers. Add a CAPTCHA (for example Cloudflare Turnstile) for stronger bot protection.
- Move to PostgreSQL and a Redis-backed rate limiter when running more than one server.
- Webhook deliveries already use a durable queue in the database. Domain re-verification still runs on a timer inside the server. At high volume, move both to a dedicated job queue (BullMQ, SQS).
- Webhook custom header values (such as CRM API keys) and signing secrets are stored as plain text in the database. Encrypt them before production.
- View counts include every widget load and can be inflated by bots.
- Accounts: add two-factor authentication (TOTP) and single sign-on (Google / Microsoft) for companies that need them.
- Roles apply to the whole company. Limiting a role to specific forms or campuses (for example, a counsellor who sees only one campus's leads) is the next step.
- Set `SMTP_URL` in production: invitations, password resets and verification links are sent by email.
- Still to build: ready-made CRM integrations, file uploads, form analytics, billing per company.
