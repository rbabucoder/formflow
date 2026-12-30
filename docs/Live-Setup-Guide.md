# FormFlow: Live Setup aur Client Onboarding Guide

<!-- subtitle: Pehla Platform Admin account banane se lekar client ki website par form chalane tak, saare steps. Hierarchy, domains, team, roles aur activity logs ke saath. -->

**Kiske liye:** developer (platform admin) jo clients ke liye companies banata hai, aur client owners jo apni company chalate hain.  ·  **Live URL:** https://frank-bisque-salmon-91.hostingersite.com

Yeh site abhi Hostinger ke temporary domain par hai. Passwords is PDF mein nahi hain. Inhe alag aur safe jagah rakho.

---

## 1. Saare steps ek nazar mein

```text
DEVELOPER (Platform Admin)                     CLIENT (Owner)
──────────────────────────                     ──────────────
1. Pehla Platform Admin account   (sec 3)
2. Public sign-up band            (sec 3)
3. Client ki company banao        (sec 5)
   + owner ko invite link bhejo  ───────────▶  4. Invite link kholo, password set karo (sec 6)
                                               5. Form banao                          (sec 7)
6. Client ka domain add + verify  (sec 8)
                                               7. Embed code website par lagao        (sec 9)
                                               8. Leads dekho, export karo            (sec 10)
                                               9. Team bulao, roles banao             (sec 11)
10. Activity logs par nazar rakho (sec 12)
```

---

## 2. Hierarchy: kaun kya hai

FormFlow mein teen level hain. Har level ka kaam alag hai.

```text
Platform Admin  (aap, developer)
│   Companies banata hai, owners ko invite karta hai, suspend/delete karta hai,
│   har company ke DOMAINS add/verify karta hai, aur saare ACTIVITY LOGS dekhta hai.
│   Kisi company ke forms ya leads NAHI dekh sakta.
│
├── Company A  (client 1)
│   ├── Owner      → poora control, roles bhi
│   ├── Admin      → sab kuch, sirf roles aur company settings nahi
│   ├── Editor     → forms banana/badalna, leads par kaam (CRM), dashboard
│   ├── Viewer     → leads aur dashboard sirf dekhna
│   └── Custom role (jaise "Counsellor") → jo permissions aap chuno
│       Forms · Responses (leads) · Webhooks · Team · Domains (sirf dekhna)
│
├── Company B  (client 2)
│   └── ... (Company A se bilkul alag, ek doosre ka data nahi dikhta)
│
└── Company C ...
```

| Level | Kaun | Kya kar sakta hai | Kya nahi kar sakta |
|---|---|---|---|
| Platform admin | Aap (developer) | Companies banana, owner invite karna, suspend/delete, users unlock/disable karna, **domains add/verify karna**, **saare activity logs dekhna** | Kisi company ke forms ya leads dekhna |
| Owner | Client ka main aadmi | Apni company ke forms, leads, webhooks, team, roles | Domains add/verify karna, activity logs dekhna, doosri companies dekhna |
| Admin / Editor / Viewer / Custom | Client ki team | Jo unke role mein allowed hai | Role se bahar kuch bhi |

**Zaroori baatein:**

- Har company ka data bilkul alag hai. Company A ka owner Company B ke forms ya leads kabhi nahi dekh sakta.
- Platform admin bhi kisi company ke forms ya leads nahi dekh sakta. Client ka data client ke paas rehta hai.
- Ek hi email kai companies ka member ho sakta hai. Woh login ke baad sidebar ke upar wale company box se **Switch company** karta hai.
- Permissions server par check hoti hain. Dashboard sirf woh cheezein chhupata hai jo user use nahi kar sakta.
- Har company mein kam se kam ek Owner hamesha rehta hai.

---

## 3. Shuruaat: pehla Platform Admin account

Platform admin ke liye koi alag register page nahi hai. Security ke liye jaan-boojh kar aisa rakha gaya hai, warna koi bhi khud ko admin bana leta. Pehla admin server par ek command (`admin:create`) se banta hai, in do mein se kisi ek tareeke se.

> **Command kahan chalti hai:** Hostinger par SSH mein Node PATH par nahi hota, isliye yeh command deploy build ke dauraan chalayi jaati hai: ek baar ke liye build script ke end mein jodo, deploy karo, phir hata do. Command ka output (Option A ka link bhi) hPanel mein deployment ke build log mein dikhta hai.

**Option A: Seedha Platform Admin, bina company ke (recommended)**

Jab aap sirf clients ki companies chalaoge aur apne liye koi company nahi chahiye.

**Step 1.** Server par yeh command chalao (upar wale note ke hisaab se), apne email aur naam ke saath:

```bash
npm run admin:create -w server -- aapka@email.com "Aapka Naam"
```

**Step 2.** Command build log mein ek one-time link deta hai (1 ghante valid). Woh link browser mein kholo.

**Step 3.** Apna password set karo (kam se kam 10 characters).

**Step 4.** https://frank-bisque-salmon-91.hostingersite.com/login par login karo. Seedha Admin page khulega.

**Option B: `/register` se, phir admin banana**

Jab aapko apni khud ki company bhi chahiye (jaise apne forms ke liye).

**Step 1.** https://frank-bisque-salmon-91.hostingersite.com/register kholo.

**Step 2.** Naam, email, password aur company ka naam (jaise "RB Tech Studio") bharo, phir **Create account** dabao. Aap us company ke Owner ban jaate ho.

**Step 3.** Server par wahi command apne email ke saath chalao. Existing account Platform Admin ban jaata hai, aur password wahi rehta hai:

```bash
npm run admin:create -w server -- aapka@email.com
```

**Step 4.** Logout karke dobara login karo. Sidebar mein **Platform** section aa jaayega.

**Uske baad: public sign-up band karo**

Pehla admin ban jaane ke baad `/register` band kar do, taaki koi aur apni company na bana sake. Iske liye Hostinger par environment variable `ALLOW_SIGNUP` ko `false` karo, aur app restart karo. Ab nayi companies sirf Platform Admin bana sakta hai (section 5).

> Aur admin banane hain to Platform admin → **Users** tab mein kisi user par **Make platform admin** dabao.

---

## 4. Login aur sidebar

**Sab log ek hi page se login karte hain:** https://frank-bisque-salmon-91.hostingersite.com/login

Login ke baad left sidebar mein dikhta hai:

- **Sabse upar:** company ka naam aur aapka role (jaise "ABC College · Owner"). Ek se zyada company ho to is par click karke switch karo.
- **Dashboard, Leads, Follow-ups, Customers, All entries:** leads aur analytics ka kaam (section 10).
- **Forms section:** Forms, Form analytics, Reports, Webhooks.
- **Company section:** Team, Roles, Company settings.
- **Platform section (sirf platform admin ko):**
  - **Platform admin:** companies aur users
  - **Activity logs:** saare logs, categories ke saath (section 12)

---

## 5. Developer: nayi client company banana

Yeh kaam aap (platform admin) karte ho. Client khud sign-up nahi karta.

**Step 1.** Apne platform admin account se login karo.

**Step 2.** Sidebar mein **Platform admin** kholo.

**Step 3.** **New customer company** section mein bharo:

- **Company name:** client ki company ka naam (jaise "ABC College")
- **Owner's email:** client ka asli email

**Step 4.** **Create & invite** dabao.

**Step 5.** Invite link copy karo. Email abhi set nahi hai, isliye link screen par dikhta hai. Yeh link client ko WhatsApp ya email se bhejo.

> Invite link 7 din chalta hai aur sirf ek baar use hota hai. Expire ho jaaye to company ki **Details** kholo → **Invite an owner** se naya link banao.

**Step 6.** Company list mein nayi company dikhegi. **Details** kholne par dikhta hai:

- members aur pending invitations
- forms, domains aur roles ki ginti
- **Domains:** is company ke domains add, verify aur remove karna (section 8)
- **Activity:** is company mein kisne kya kiya (section 12)

**Company ke saath aur kya kar sakte ho:**

- **Suspend:** company ke log login nahi kar paayenge, aur unke forms band ho jaayenge. Data rehta hai. **Restore access** se wapas chalu karo.
- **Delete permanently:** company aur uska saara data hamesha ke liye hat jaata hai. Wapas nahi aata. Confirm ke liye company ka naam type karna padta hai.

**Users tab (Platform admin → Users):**

- **Unlock:** 5 galat password ke baad account 15 minute ke liye lock hota hai. Unlock se turant khul jaata hai.
- **Disable:** user ka login band, aur woh har device se turant logout ho jaata hai.
- **Make platform admin / Remove platform admin**

---

## 6. Client owner: pehli baar login

Yeh steps client ko bhejo.

**Step 1.** Developer ka bheja invite link kholo.

**Step 2.** Screen par "You are invited" dikhega. Apna naam aur password bharo (kam se kam 10 characters, aasaan password allowed nahi).

**Step 3.** **Create account and join** dabao. Aap apni company ke Owner ban jaate ho.

**Step 4.** Agli baar se seedha https://frank-bisque-salmon-91.hostingersite.com/login par email aur password se login karo.

> Agar is email ka account pehle se hai, to link kholne par pehle login karna padta hai. Sirf link se kisi ka account nahi khulta.

---

## 7. Client owner: form banana

**Step 1.** Sidebar mein **Forms** kholo aur **+ New form** dabao.

**Step 2.** **Fields** mein fields add karo. Types: text, email, phone, number, date, dropdown, single choice, multiple choice. Har field ko required bana sakte ho.

**Step 3.** **Settings** mein submit button ka label aur "thank you" message set karo.

**Step 4.** **Where this form can run** mein chuno ki form kaunse verified domains par chale. Kuch na chuno to saare verified domains par chalega.

**Step 5.** Right side mein **Live preview** dekho, phir **Save changes** dabao.

Forms list mein har form ke Views, Responses aur Conversion % dikhte hain. **Duplicate** se kisi form ki copy ban jaati hai.

---

## 8. Platform admin: client ka domain add aur verify karna

Form sirf verified website par chalta hai, taaki koi aur site client ka form na chala sake. **Domains sirf platform admin (aap) add, verify aur remove kar sakte ho.** Client sirf dekh sakta hai ki kaunse domains verified hain.

**Step 1.** Platform admin → company ki **Details** kholo aur **Domains** section mein jao.

**Step 2.** Client ki website ka domain daalo (jaise `abccollege.com`) aur **Add domain** dabao. "Also allow subdomains" on rakho to www, apply, admissions jaise subdomains bhi chalenge.

**Step 3.** Teen mein se koi ek tareeka chuno. DNS client ke paas ho to record client se lagwao, ya uska DNS access lekar khud lagao:

| Tareeka | Kya karna hai |
|---|---|
| DNS TXT (recommended) | Domain ke DNS mein TXT record banao. Name: `_formflow-verify.abccollege.com`, Value: jo dashboard dikhaye (`formflow-verify=...`) |
| Meta tag | Website ke homepage ke `<head>` mein dashboard wala `<meta>` tag lagao |
| HTML file | Website par `/.well-known/formflow-verify.txt` file banao, usme dashboard wala text daalo |

**Step 4.** **Verify** dabao. DNS badalne mein kuch minute se kuch ghante lag sakte hain. Pass na ho to thodi der baad dobara **Verify** dabao.

> Verified domain har kuch ghante mein dobara check hota hai. Record hata diya to 3 baar fail hone ke baad verification hat jaati hai, aur form us site par band ho jaata hai.

---

## 9. Client owner: website par form lagana

**Step 1.** Form kholo. **Embed on your website** section mein embed code milega.

**Step 2.** Yeh code website ke us page par paste karo jahan form dikhana hai:

```html
<div data-formflow="FORM_KEY"></div>
<script src="https://frank-bisque-salmon-91.hostingersite.com/widget.js" async></script>
```

`FORM_KEY` dashboard apne aap bhar deta hai. Code waisa ka waisa copy karo.

**Optional settings:**

- **Rang badalna:** `[data-formflow] { --ff-primary: #e11d48; --ff-radius: 6px; }`
- **Title chhupana:** div mein `data-hide-title="true"` lagao
- **React/Vue jaisi SPA:** div add karne ke baad `window.FormFlow.mount()` call karo

> Form sirf verified domain par chalta hai (section 8). Domain verify nahi hai to form "not allowed" error dikhayega.

---

## 10. Leads, CRM, analytics aur reports

Har form submission apne aap ek **lead** ban jaata hai. Naam, email aur phone form ke fields se khud nikal aate hain, aur same email ya phone wale log ek hi **customer** ke neeche jud jaate hain.

### 10.1 Dashboard (analytics)

**Step 1.** Sidebar mein **Dashboard** kholo.

**Step 2.** Upar se date range chuno (Today, 7 days, 30 days, 90 days, This month, This year, 12 months, ya Custom). Grouping chuno: Daily, Weekly, Monthly, Yearly. Chaho to ek form chuno.

**Step 3.** Yeh dikhega:

- **Cards:** Submissions, Form views, Incomplete (form bharna shuru kiya par submit nahi kiya), View → submit %, Converted leads, Lead conversion %. Har card par pichle period se badlav (▲/▼).
- **Chart:** submissions aur conversions samay ke saath. Mouse le jaao to us din ki ginti dikhegi. **Show as table** se table bhi dekh sakte ho.
- **Lead pipeline:** kitne New, Contacted, Interested, Converted, Lost.
- **Lead sources:** Google, Facebook, Direct waghera, har source ka conversion %.
- **Top forms** aur **Team performance:** kis member ke paas kitne leads, kitne convert hue, kitne follow-up overdue hain.

> Form views aur "incomplete" widget ke naye version se gine jaate hain, isliye purane dino mein sirf submissions dikhenge.

### 10.2 Leads (CRM)

**Step 1.** Sidebar mein **Leads** kholo. Upar status ke tabs hain, har tab par ginti ke saath.

**Step 2.** Filter karo: search (naam, email, phone ya koi bhi answer), form, kisko assigned hai (me / unassigned / member), follow-up (overdue, today, upcoming), aur date range. Sort: date (newest/oldest), next follow-up, last status change, ya naam. Neeche pagination aur rows per page.

**Step 3.** Kisi lead par click karo. Drawer khulega:

- **Status** badlo: New → Contacted → Interested → Converted / Lost.
- **Assigned to:** lead kisi team member ko do.
- **Follow-ups:** date, time aur note daal kar **Add reminder**. Kaam ho jaaye to checkbox tick karo.
- **Activity:** Note, Call, Email, Meeting ya WhatsApp ka record likho. Status badalna, assign karna, follow-up sab yahan timeline mein apne aap aata hai.
- **Answers** aur **Customer history:** is insaan ki baaki enquiries.

**Step 4.** Bahut saare leads ek saath badalne ho to checkbox se chuno. Upar kaali bar se status ya assignee set karo.

### 10.3 Follow-ups aur reminders

- Sidebar mein **Follow-ups** ke saamne laal ginti = aapke overdue aur aaj ke follow-ups.
- **Follow-ups** page par Overdue, Today, Upcoming, Done tabs hain. **Mine / Everyone** se switch karo.
- Follow-up ka time aate hi assigned member ko **email reminder** jaata hai (iske liye SMTP set hona chahiye, section 14).

### 10.4 Customers

**Customers** page par har insaan ka ek record hai (email ya phone se match). Uski saari enquiries, status aur poori interaction history ek jagah dikhti hai.

### 10.5 All entries aur export

**All entries** (pehle "Responses") mein form-wise saari entries hain: search, sort, date range, field filters. **CSV/JSON export** mein ab **Lead status** aur **Assigned to** column bhi aate hain (iske liye "Export responses" permission chahiye).

### 10.6 Form analytics

**Form analytics** page par har form ke views, submissions, completed %, view → submit %, lead conversion % aur incomplete dikhte hain. Kisi bhi column par click karke sort karo. Sabse achha form **Top performer** badge ke saath dikhega. **Compare with custom range** tick karke do alag date ranges compare karo.

### 10.7 Reports (download)

**Step 1.** Sidebar mein **Reports** kholo.

**Step 2.** Report chuno: Form-wise submissions, Lead generation, Lead conversion, Date-wise performance, ya Team performance.

**Step 3.** Date range aur form chuno. Neeche preview dikhega.

**Step 4.** **Download CSV** dabao. File Excel mein khul jaati hai. (Lead generation report ke liye "Export responses" permission chahiye.)

Bots se bachane ke liye honeypot field aur "too fast" check apne aap lagte hain. Aise submissions save nahi hote.

---

## 11. Client ki team aur roles

**Team member bulana:**

**Step 1.** Sidebar mein **Team** kholo.

**Step 2.** **Invite people** mein email daalo (kai emails comma se alag karke) aur **Role** chuno. Sirf leads aur analytics dekhne wale ke liye **Viewer** chuno. Leads par kaam karne wale (status, notes, follow-ups) ke liye **Editor**, ya apna role banao.

**Step 3.** **Send invite** dabao aur link member ko bhejo.

**Apna role banana (jaise "Counsellor"):**

**Step 1.** Sidebar mein **Roles** kholo aur **New role** dabao.

**Step 2.** Role name aur description likho, phir permissions chuno.

**Step 3.** **Save role** dabao. Ab Team mein invite karte waqt yeh role chun sakte ho.

| Permission group | Permissions |
|---|---|
| Forms | View forms · Create and edit forms · Delete forms |
| Responses | View responses · Export responses · Delete responses |
| Leads (CRM) | Work on leads (status, notes, follow-ups) · Assign leads to team members |
| Analytics | View dashboard, form analytics and reports |
| Domains | View domains (add/verify sirf platform admin) |
| Webhooks | View webhooks · Manage webhooks |
| Team | View team · Manage team · Manage roles |
| Company | Company settings |

> Koi role sirf wahi permissions de sakta hai jo uske paas khud hain. Owner role ko sirf Owner hi badal sakta hai.

---

## 12. Activity logs (sirf platform admin)

Har cheez ka record banta hai, chahe platform admin kare ya company ka koi user. **Yeh logs sirf platform admin dekh sakta hai.** Company owner ya members ko activity log nahi dikhta.

**Kahan dekhna hai:** sidebar mein **Platform → Activity logs** kholo.

**Page par:**

- **Upar category tabs, har ek ke saath count:** All · Sign-ins & accounts · Security alerts · Leads (responses) · Forms · Team & roles · Domains · Webhooks · Platform admin · Other changes
- **Security alerts:** inme entries hon to count **laal** dikhta hai, aur table mein woh rows bhi halki laal hoti hain. Isme galat password, account lock aur bina permission ki koshish aati hai.
- **Time:** Today · 7 days · 30 days · All time
- **Company:** ek company chuno, ya sab companies aur platform
- **Person:** email se search

Ek company ka log uski **Platform admin → company Details → Activity** mein bhi dikhta hai.

**Har record mein hota hai:** kab, kaunsi company, kisne (email), kya kiya, details, IP address aur browser/device (jaise "Chrome · Windows").

| Kya record hota hai | Examples |
|---|---|
| Login aur account | Login, galat password, account lock, logout, password change/reset, naam badalna, device se sign out, company switch |
| Leads | Leads dekhna (har 10 minute mein ek record), export, delete, webhook dobara bhejna |
| Forms | Banana, edit, publish/pause, duplicate, delete |
| Team aur roles | Invite, join, role badalna, member hatana, role banana/edit/delete |
| Domains | Add, verify, verify fail, remove |
| Webhooks | Add, edit, delete, test, redeliver, secret rotate |
| Platform admin | Company banana/rename/suspend/delete, owner invite, user disable/unlock, admin pages dekhna |
| Security | Bina permission kuch karne ki koshish ("was denied access") |

Logs 365 din tak rehte hain. Dashboard se koi bhi, platform admin bhi, log delete nahi kar sakta.

---

## 13. Developer checklist

**Ek baar (shuruaat mein):**

1. Pehla Platform Admin account banao (section 3)
2. Public sign-up band karo (`ALLOW_SIGNUP=false`)
3. Apna password safe jagah save karo

**Har naye client ke liye:**

1. Platform admin → **New customer company** → company name aur owner's email → **Create & invite**
2. Client ko bhejo:
   - Invite link (7 din valid)
   - Login page: https://frank-bisque-salmon-91.hostingersite.com/login
   - Yeh guide (sections 6, 7, 9, 10, 11)
3. Client ka domain khud add aur verify karo (section 8)
4. Client ko embed code lagane mein madad karo (section 9)
5. Test submission bhejo aur client se confirm karo ki lead dikh rahi hai
6. Kuch gadbad lage to **Activity logs** mein check karo (section 12)

**Kabhi mat karo:**

- Apna platform admin login client ko dena
- Ek client ka login doosre client ko dena
- Bina wajah kisi company ko delete karna (data wapas nahi aata)

---

## 14. Abhi ki limits aur aage ka kaam

| Cheez | Abhi | Aage kya karna hai |
|---|---|---|
| Domain | Temporary `hostingersite.com` domain | Apna domain lagao, phir `PUBLIC_URL` update karo |
| Email | Set nahi hai. Invite links haath se bhejne padte hain, "Forgot password" kaam nahi karta | Hostinger mailbox ka `SMTP_URL` set karo |
| Public sign-up | Abhi on hai, koi bhi `/register` se company bana sakta hai | Pehla admin banne ke baad off karo (`ALLOW_SIGNUP=false`) |
| Database | SQLite (ek file) | Zyada traffic par PostgreSQL |
| Spam | Honeypot aur speed check | Zaroorat ho to CAPTCHA (Cloudflare Turnstile) |
