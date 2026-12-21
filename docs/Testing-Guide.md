# FormFlow: Local Testing Guide

<!-- subtitle: Companies, team, roles aur login ko apne computer par step-by-step check karne ka tareeka. -->

**Kiske liye:** jo FormFlow ko apne computer par (localhost) test kar raha hai.  ·  **Poori feature guide:** `docs/FormFlow-Guide.pdf`

Yeh guide sirf local testing ke liye hai. Neeche diye accounts aur passwords sirf aapke computer ke demo database mein hain. Production mein inhe kabhi use mat karna.

---

## 1. App chalana

**Step 1.** VS Code ka terminal kholo (Ctrl + \`) aur yeh chalao:

```bash
cd e:\test-backend
npm run dev
```

**Step 2.** Browser mein kholo: **http://localhost:5173**

- Dashboard: http://localhost:5173
- API aur widget: http://localhost:4000
- Band karna ho to terminal mein **Ctrl + C**.

---

## 2. Pehle se bane test accounts

| Role | Email | Password | Kya dikhega |
|---|---|---|---|
| Owner aur Platform admin | `demo@formflow.test` | `demo12345` | Saare pages: Forms, Responses, Webhooks, Domains, Team, Roles, Activity log, Company settings, Platform admin |
| Counsellor (limited role) | `counsellor@formflow.test` | `calls-leads-daily-2027` | Sirf Forms (view only) aur Responses (dekhna aur export) |

> **Tip:** do alag user ek saath dekhne ke liye ek **normal window** aur ek **incognito window** use karo. Ek hi window mein do log in nahi rahenge.

---

## 3. Teen level samjho

| Level | Kaun | Kya karta hai |
|---|---|---|
| **Platform admin** | Aap (FormFlow chalane wale) | Customer companies banana, suspend ya delete karna, users disable karna. Companies ke forms aur leads **nahi** dikhte. |
| **Company** | Har customer (jaise ek school ya university) | Apne forms, leads, domains, webhooks, team aur roles. Doosri company ka kuch nahi dikhta. |
| **Member** | Company ke andar ke log | Sirf wahi kar sakte hain jo unka **role** allow karta hai. |

**Zaroori:** forms aur leads **company ke** hote hain, kisi ek insaan ke nahi. Isliye company ke har member ko (role ke hisaab se) company ke saare forms dikhte hain. Jaise ek university ki poori admission team ek hi forms aur leads par kaam karti hai.

"Admin" role company ka admin hota hai, platform admin nahi. Uske sidebar mein "Platform admin" nahi aata.

---

## 4. Naya user bana kar check karna

**Step 1.** `demo@formflow.test` se login karo → sidebar mein **Team**.

**Step 2.** "Invite people" mein koi bhi email daalo (jaise `test1@formflow.test`), role chuno → **Send invite**.

**Step 3.** Local mein email nahi jaata, isliye invite link usi page par dikhega → **Copy** karo.

**Step 4.** Woh link **incognito window** mein kholo → naam aur password daalo → **Create account and join**.

**Step 5.** Ab us user ke role ke hisaab se sidebar aur buttons check karo.

- Email asli hona zaroori nahi hai: local mein koi email bheja hi nahi jaata.
- Password kam se kam **10 characters** ka ho, common password na ho, aur usme email ya naam na ho.
- Invite link **7 din** chalta hai aur sirf **ek baar** kaam karta hai. Team page par **Resend** se naya link milta hai, **Cancel** se band hota hai.

---

## 5. Kaun se roles bana kar test karein

### Pehle se bane roles

Har company ko yeh 4 roles apne aap milte hain:

| Role | Kya kar sakta hai | Kya check karo |
|---|---|---|
| **Owner** | Sab kuch | Isko edit ya delete nahi kar sakte |
| **Admin** | Roles aur company settings chhod kar sab kuch | Team page khulta hai, lekin Roles page par **+ New role** nahi dikhta |
| **Editor** | Forms banana aur edit karna, leads export karna | Form edit hota hai, lekin **Delete form** button nahi dikhta |
| **Viewer** | Sirf forms aur leads dekhna | Form editor mein **View only** dikhta hai, export button nahi dikhta |

### Apne roles banao

`demo@formflow.test` se login → **Roles** → **+ New role** → naam daalo aur permissions tick karo:

| Role ka naam | Kaun si permissions tick karo | Kya hona chahiye |
|---|---|---|
| **Counsellor** | Export responses | Sirf Forms (view only) aur Responses dikhenge; export chalega |
| **Marketing** | Create and edit forms, View domains | Forms bana sakta hai, lekin **Responses** (leads) nahi dikhenge |
| **HR / Team manager** | Manage team | Team aur Roles page dikhega (Roles sirf dekh sakta hai). Kisi ko Admin banane par error aayega |
| **Tech** | Manage domains, Manage webhooks | Domains aur webhooks manage kar sakta hai, leads delete nahi kar sakta |

> Kuch permissions apne aap judti hain: jaise **Export responses** tick karoge to **View responses** aur **View forms** bhi tick ho jaayenge, kyunki bina dekhe export nahi ho sakta.

**Step.** Har role ke liye Team page se ek invite bhejo (`counsellor2@formflow.test`, `marketing@formflow.test`, `hr@formflow.test`, `tech@formflow.test`), har link incognito mein khol kar account banao, aur har user se login karke dekho ki kya dikhta hai.

---

## 6. Security checks (zaroor karna)

| Kya karo | Kya hona chahiye |
|---|---|
| **HR** user se kisi ko **Admin** role do | Error: HR khud Admin se kam hai, isliye nahi de sakta |
| **HR** user se Admin wale member ko **Remove** karo | Error |
| **Owner** role ko **Edit** ya **Delete** karo | Allowed nahi |
| Company ka **akela Owner** company chhode (Company settings → Leave) | Error: pehle kisi aur ko Owner banao |
| **Counsellor** role se permission hatao, phir counsellor page refresh kare | Access turant chala jaata hai |
| Kisi member ko **Remove** karo | Uska access agle click par khatam |
| Webhooks sirf **dekh** sakne wala user webhook kholta hai | Secret aur API key `••••••` mein chhupi dikhti hai |
| Kisi role ko delete karo jisme members hain | Error: pehle members ko doosre role mein daalo |

Har badlav **Activity log** mein dikhna chahiye: kisne kiya, kab, aur kis IP se.

---

## 7. Doosri company: data alag rehta hai ya nahi

**Step 1.** `demo@formflow.test` se login → **Platform admin** → **+ New company**.

**Step 2.** Company ka naam daalo (jaise `Test School`) aur owner ka email (jaise `school@formflow.test`) → **Create & invite**.

**Step 3.** Jo invite link dikhe, use **naye incognito window** mein kholo aur account banao.

**Step 4.** Is user se login karo:
- **Forms** list khaali honi chahiye.
- **Team** mein sirf yahi ek member hona chahiye.
- Sidebar mein **Platform admin** nahi hona chahiye.

**Step 5.** Is company mein ek form banao.

**Step 6.** Ab `test1@formflow.test` (ya `demo@formflow.test`) se login karo: `Test School` ka form wahan **nahi** dikhna chahiye.

Yeh sirf menu mein chhupaya nahi gaya hai: server har request par company check karta hai. Doosri company ka user kisi form ka ID khud URL mein daal de, tab bhi "not found" aata hai.

**Ek insaan, do companies:** agar do companies ek hi email ko invite karein, to woh dono mein hoga. Sidebar ke upar company ka naam click karke company badal sakta hai. Ek waqt par ek hi company ka data dikhta hai.

---

## 8. Platform admin ke checks

| Kya karo | Kya hona chahiye |
|---|---|
| Platform admin → company par click → **Suspend company** | Us company ke members ko "suspended" message aata hai, uske forms website par load nahi hote |
| **Restore access** | Sab wapas chalu |
| Platform admin → **Users** → **Actions** → **Disable account** | Woh user turant sign out, dobara login nahi kar sakta |
| Company **Delete**: naam galat type karo | Delete button band rehta hai |
| Apna hi account disable karo | Allowed nahi |

---

## 9. Login aur password ke checks

| Kya karo | Kya hona chahiye |
|---|---|
| 5 baar galat password | Account **15 minute** ke liye lock. Platform admin → Users → Actions → **Unlock sign-in** se turant khulta hai |
| Login page → **Forgot password?** | "Check your email" dikhta hai. Local mein email server wale terminal mein print hota hai: wahan se link copy karke kholo |
| Reset link se naya password set karo | Saare devices se sign out; purana password nahi chalta; link dobara kaam nahi karta |
| Apna naam (neeche sidebar) → **Change password** | Doosre devices sign out ho jaate hain, yeh wala chalta rehta hai |
| **Where you're signed in** → kisi doosre device ka **Sign out** | Woh window agle click par login page par chali jaati hai |
| Jo email exist nahi karta, us par Forgot password | Wahi "Check your email" message (kisi ko pata nahi chalta ki account hai ya nahi) |

---

## 10. Kuch dikkat aaye to

| Problem | Kya karo |
|---|---|
| Page khul hi nahi raha | Terminal mein `npm run dev` chal raha hai? Band ho to dobara chalao |
| "You don't have access to this page" | Us user ke role mein woh permission nahi hai. Owner se role badlwao |
| Invite link "invalid or expired" | Link use ho chuka, cancel hua, ya 7 din purana hai. Team page par **Resend** karo |
| "Sign in as … to accept this invitation" | Us email ka account pehle se hai. Usse login karo, phir link dobara kholo |
| "Too many failed attempts" | 15 minute ruko, ya platform admin se Unlock karwao |
| Login ke baad bhi purana user dikh raha | Doosre user ke liye incognito window use karo, ya Sign out karke login karo |
