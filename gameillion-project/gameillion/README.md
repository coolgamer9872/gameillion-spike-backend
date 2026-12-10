# Gameillion — game + $2.99/month Unlimited subscription (Stripe TEST mode ready)

`index.html` is your original game (all worlds, questions, scoring, results screens and pages preserved) with the
subscription UI wired in. `api/` contains the Vercel serverless backend. Nothing charges real money unless you
deliberately switch to live keys **and** set `ALLOW_LIVE_PAYMENTS=true`.

---------------------------------------------------------------------------------------------------

## 1. How the frontend connects to the backend

```
Browser (index.html)                         Vercel functions (api/)                      Services
────────────────────────────────────────────────────────────────────────────────────────────────────────
page load ──GET /api/entitlement──────────▶ reads HttpOnly cookie gm_sid ─▶ Redis        (what do I get?)
                                              session → email hash → subscription record
Unlock Unlimited ─POST create-checkout-session▶ Stripe Checkout Session (mode=subscription,  ──▶ Stripe
                                              price from env, one-time nonce cookie gm_co)
          ◀──── {url} ── location.assign(url) ── customer pays on Stripe's page
Stripe ─redirect─▶ /?checkout=success&session_id=…
page ─POST checkout-status────────────────▶ asks Stripe directly; needs matching gm_co cookie;
                                              only then creates the session cookie gm_sid
Stripe ─signed webhook──▶ POST /api/stripe-webhook ─▶ verifies signature, re-fetches the subscription
                                              from Stripe, stores status in Redis (idempotent)
Manage subscription ─POST create-portal-session▶ Stripe Billing Portal (cancel / card / invoices)
Restore access ─POST restore-request──────▶ emails a 6-digit code (Resend)  ─ POST restore-verify ─▶ sets gm_sid
```

Rules the code enforces:
* Unlimited is on **only** if `/api/entitlement` says so. `localStorage` is never consulted; visiting the success URL proves nothing.
* Stripe is the source of truth: every webhook re-fetches the subscription from Stripe, and records older than 6 h are re-verified when read.
* Access rules: `active`/`trialing` → on · cancelled-at-period-end → on until the paid period ends · `past_due` → on for **3 days** from the first failure, then off (back on automatically once Stripe collects payment) · cancelled/unpaid/incomplete/paused → off.
* No free trial is requested by the code. (If your Stripe price/product has a trial configured in the dashboard, remove it.)
* Daily run, attempts, streaks and stats are untouched by Unlimited (it never reads or writes the `gm2` save).

### Frontend changes inside `index.html`
Search for `PAYWALL + SUBSCRIPTION` (one block: API helper, entitlement state, paywall dialog, restore dialog, checkout-return handler,
account buttons, Unlimited play loop). Other small edits: the Unlock buttons call `unlimitedBtn`, `nextW()`/`question()`/`lock()` handle
`M==='unlimited'`, and all legal/FAQ/meta text was rewritten for the recurring subscription.

---------------------------------------------------------------------------------------------------

## 2. Project layout
```
index.html                     the game (modified)
api/entitlement.js             GET  what does this browser get?
api/create-checkout-session.js POST start Stripe Checkout
api/checkout-status.js         POST success page → server verifies with Stripe
api/stripe-webhook.js          POST Stripe → us (signature verified, raw body)
api/create-portal-session.js   POST Stripe Billing Portal
api/restore-request.js         POST email a one-time code
api/restore-verify.js          POST code → sign this device in
api/logout.js                  POST sign out this device
api/_lib/                      shared backend code (the underscore keeps it from becoming endpoints; this is the
                               `lib/` folder – Vercel requires it to live under api/ with a leading underscore here)
test/smoke.js, test/e2e.js     automated tests (no network, no keys)
package.json, package-lock.json, vercel.json, .gitignore, .env.example, README.md
```

---------------------------------------------------------------------------------------------------

## 3. Environment variables (Vercel → Project → Settings → Environment Variables)

| Variable | Value | Notes |
|---|---|---|
| `PAYMENTS_ENABLED` | `true` | Master switch. Anything else = site behaves like before, payment endpoints refuse. |
| `ALLOW_LIVE_PAYMENTS` | `false` | A `sk_live_` key is ignored unless this is `true`. Keep `false` for now. |
| `STRIPE_SECRET_KEY` | `sk_test_…` | Your TEST secret key. Server-side only. |
| `STRIPE_PRICE_ID` | `price_…` | The **TEST-mode** ID of the existing “Gameillion Unlimited” $2.99/month price (Stripe → Product catalog → Test mode → the product → copy the price ID). The live ID (`price_1UkYlI…`) only works with live keys. Do **not** create a second product. |
| `STRIPE_WEBHOOK_SECRET` | `whsec_…` | From the webhook endpoint you create in step 4.3. |
| `STRIPE_PORTAL_CONFIG_ID` | *(optional)* `bpc_…` | Leave blank to use your default portal configuration. |
| `SITE_URL` | `https://your-domain` | No trailing slash. Used for Stripe return URLs. |
| `SESSION_SECRET` | 48+ random chars | `openssl rand -base64 48`. Never reuse another project's. |
| `RESEND_API_KEY` | `re_…` | Existing Resend key. |
| `EMAIL_FROM` | `Gameillion <login@send.gameillion.com>` | Your verified sender. |
| Redis | existing | The code accepts either `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` **or** `KV_REST_API_URL` + `KV_REST_API_TOKEN` – whichever names your Vercel project already has. |

Contact email shown on the site is already `primestidestudio@gmail.com` (unchanged).
Set variables for the environment(s) you deploy (Production and/or Preview), then **redeploy**.

---------------------------------------------------------------------------------------------------

## 4. Deploying to Vercel (exact steps)

You said you have an existing Gameillion Vercel project and a throw-away “backend spike” project. Use the existing Gameillion
project for this code and ignore/delete the spike (its env vars can be copied over; do not copy anything into source files).

1. **Put these files in your Gameillion repo root** (replace the old `index.html`; add `api/`, `package.json`, `package-lock.json`, `vercel.json`, `.gitignore`, `.env.example`, `README.md`, `test/`). Commit and push, or run `npx vercel` from this folder. *Never commit `.env` files.*
2. Vercel project settings: **Framework Preset: Other**, no build command, output directory blank, Node.js 20+ (Settings → General → Node.js Version).
3. Add the environment variables from section 3.
4. **Stripe (TEST mode)**
   1. Make sure the dashboard toggle says *Test mode*.
   2. **Settings → Billing → Customer portal**: *Cancel subscriptions* enabled with **“Cancel at end of billing period”**; payment-method updates and invoice history enabled; Save. (You said this is already done – just confirm the cancellation timing.)
   3. **Developers → Webhooks → Add endpoint**: URL `https://YOUR-DOMAIN/api/stripe-webhook`; events: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`, `invoice.payment_action_required`, `customer.updated`. Copy its **signing secret** into `STRIPE_WEBHOOK_SECRET`. (If your spike project already has an endpoint, edit its URL or add a new one – each endpoint has its own secret.)
5. **Redeploy** (env changes need a new deployment).
6. Run the manual test plan below.

---------------------------------------------------------------------------------------------------

## 5. Test plan to run yourself in Stripe TEST mode (≈15 minutes)
1. Open the site → Unlimited page shows a **TEST MODE** note. Unlock Unlimited → Subscribe → pay with `4242 4242 4242 4242`, any future expiry, any CVC, any email you control.
2. You return to the site: “Confirming…” → “Unlimited is active”. Refresh – the button still says **PLAY UNLIMITED**. Play a few rounds; confirm your daily run/streak are unaffected.
3. In Stripe Dashboard (test) → Customers/Subscriptions: the subscription is Active. Webhooks page: events show 200.
4. Unlimited page → **Manage subscription** → Stripe portal opens → cancel. Return: page says it won’t renew and shows the end date; Unlimited still works.
5. Private window / other browser → **Restore access** → your checkout email → code arrives from `login@send.gameillion.com` → enter it → Unlimited on. Entering a wrong code or an unknown email gives no access.
6. Failed payment: subscribe with `4000 0000 0000 0341` (card attaches, then fails when charged) or use a **Stripe test clock** to advance past a renewal: you should see “PAYMENT PROBLEM” with access for 3 days, then “PAUSED”.
7. Tamper: edit localStorage / the success URL by hand – nothing unlocks.

---------------------------------------------------------------------------------------------------

## 6. Testing report (what was actually run)

Automated, run in the build environment with `npm test` (**16 unit tests + 11 full-stack tests, all passing**).
The full-stack test runs the real `api/` handlers behind a local HTTP server and loads the real `index.html` in a simulated browser
(jsdom) with per-device cookie jars. **Stripe, Redis and email are FAKES** (in-memory); webhook signatures are generated/verified with
Stripe's real signing library.

| # | Your checklist item | Result |
|---|---|---|
| 1 | Checkout session creation | ✅ passed against fake Stripe (mode, price from env, no trial, binding cookie) |
| 2 | Successful test payment | ⚠️ **not run against real Stripe** – simulated payment completion only. Needs your test-mode run (plan step 1). |
| 3 | Webhook processing | ✅ signed raw-body webhooks over real HTTP, duplicates ignored, bad signatures rejected. ⚠️ real Stripe-delivered events untested. |
| 4 | Unlimited unlocking | ✅ |
| 5 | Access after refresh | ✅ (fresh page, empty localStorage, still unlocked via server cookie) |
| 6 | Entitlement verification | ✅ forged/absent cookies, success-URL-only and wrong-browser claims all denied |
| 7 | Customer Portal access | ✅ portal session requested for the right customer with correct return URL. ⚠️ the real Stripe-hosted portal page untested. |
| 8 | Cancellation | ✅ state handling + UI messaging. ⚠️ real portal cancel click untested |
| 9 | Access until paid period ends | ✅ |
| 10 | Expired subscriptions lose access | ✅ |
| 11 | Email restoration | ✅ through the UI: generic replies, wrong code rejected, 5-try limit, single use, cooldown. ⚠️ real delivery via Resend / your domain untested |
| 12 | Failed payment handling | ✅ 3-day grace → paused → recovers on payment |
| – | Original game still works | ✅ daily run starts, scores and saves (`gm2`) with payments off and on; page boots with zero script errors; Unlimited rounds span multiple worlds and leave daily stats untouched. ⚠️ I could not visually inspect rendering (no real browser); layout of the new dialogs/cards reuses existing classes but should be eyeballed by you. |
| – | Real deployment on Vercel (raw-body webhook handling via `config.api.bodyParser=false`, cookies, env vars) | ⚠️ **untested** – no Vercel access from here. The code reads the raw stream defensively; if your first webhook returns 400 `body_already_parsed`, tell me. |

## 7. Before going live (not done – needs you)
1. Complete the manual test plan above.
2. Have a lawyer review the rewritten Terms/Privacy/Refund/Billing text. Choices I made that are *your* policy decisions: advance notice before price changes, no pro-rated refunds for unused time (refunds only for failure/duplicate/unauthorised/charged-after-cancelling cases), up to 5 signed-in devices per subscription, 3-day payment grace.
3. In Stripe **Live mode**: Customer portal settings, a live webhook endpoint (new `whsec_`), live key; use the live price `price_1UkYlIJeiwj099A4xCZEIYr`.
4. In Vercel **Production**: swap to live values and set `ALLOW_LIVE_PAYMENTS=true`. Make one real purchase with your own card, then cancel/refund it.
5. Optional: Stripe Tax if you need to collect sales tax/VAT.
* **Emergency off switch:** set `PAYMENTS_ENABLED=false` and redeploy. Manual revoke of one customer: create Redis key `revoked:cus_XXXX` in the Upstash console.

## 8. Known limitation
Questions, answers and scoring run in the browser (as you asked). The server proves who has paid; someone determined could edit
client code to open the Unlimited screen but cannot obtain a real session or any Stripe access.
