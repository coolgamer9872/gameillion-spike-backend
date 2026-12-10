'use strict';
// Offline tests: in-memory Redis + fake Stripe. No network, no keys, no charges.
//   npm install && npm test
const assert = require('assert');
const Stripe = require('stripe');

Object.assign(process.env, {
  PAYMENTS_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_abc', STRIPE_PRICE_ID: 'price_test',
  STRIPE_WEBHOOK_SECRET: 'whsec_testsecret', SESSION_SECRET: 'x'.repeat(40), SITE_URL: 'https://example.test',
});

// ---------- in-memory Redis ----------
const store = new Map(), exp = new Map();
const live = (k) => { if (exp.has(k) && exp.get(k) <= Date.now()) { store.delete(k); exp.delete(k); } return store.has(k); };
globalThis.__GM_REDIS__ = {
  async get(k) { return live(k) ? store.get(k) : null; },
  async set(k, v, o = {}) { if (o.nx && live(k)) return null; store.set(k, v); if (o.ex) exp.set(k, Date.now() + o.ex * 1000); else if (!o.keepTtl) exp.delete(k); return 'OK'; },
  async del(k) { const had = live(k); store.delete(k); exp.delete(k); return had ? 1 : 0; },
  async exists(k) { return live(k) ? 1 : 0; },
  async incr(k) { const n = (live(k) ? store.get(k) : 0) + 1; store.set(k, n); return n; },
  async expire(k, s) { if (live(k)) exp.set(k, Date.now() + s * 1000); },
  async sadd(k, ...m) { const s = live(k) ? store.get(k) : new Set(); m.forEach((x) => s.add(x)); store.set(k, s); },
  async srem(k, ...m) { if (live(k)) m.forEach((x) => store.get(k).delete(x)); },
  async smembers(k) { return live(k) ? [...store.get(k)] : []; },
  async scard(k) { return live(k) ? store.get(k).size : 0; },
  async zadd(k, { score, member }) { const z = live(k) ? store.get(k) : new Map(); z.set(member, score); store.set(k, z); },
  async zremrangebyscore(k, a, b) { if (live(k)) for (const [m, s] of store.get(k)) if (s >= a && s <= b) store.get(k).delete(m); },
  async zcard(k) { return live(k) ? store.get(k).size : 0; },
  async zrange(k, a, b) { if (!live(k)) return []; const all = [...store.get(k)].sort((x, y) => x[1] - y[1]).map((x) => x[0]); return all.slice(a, b + 1); },
  async zrem(k, ...m) { if (live(k)) m.forEach((x) => store.get(k).delete(x)); },
};

// ---------- fake Stripe ----------
const real = new Stripe('sk_test_abc');
const T = () => Math.floor(Date.now() / 1000);
const DAY = 86400;
const subs = new Map(), sessions = new Map(), customers = new Map();
let mailed = [];
globalThis.__GM_MAIL__ = async (to, code) => { mailed.push({ to, code }); };
let lastCreate, lastPortal;
globalThis.__GM_STRIPE__ = {
  webhooks: real.webhooks,
  customers: { async retrieve(id) { return customers.get(id) || { id, email: null }; } },
  subscriptions: {
    async retrieve(id) { if (!subs.has(id)) { const e = new Error('missing'); e.code = 'resource_missing'; throw e; } return subs.get(id); },
    async list({ customer }) { return { data: [...subs.values()].filter((s) => s.customer === customer) }; },
  },
  checkout: { sessions: {
    async create(p) { lastCreate = p; return { id: 'cs_test_created', url: 'https://checkout.stripe.test/pay' }; },
    async retrieve(id) { if (!sessions.has(id)) throw new Error('nope'); return sessions.get(id); },
  } },
  billingPortal: { sessions: { async create(p) { lastPortal = p; return { url: 'https://billing.stripe.test/p' }; } } },
};
const mkSub = (o = {}) => ({
  id: 'sub_1', customer: 'cus_1', status: 'active', created: T(), cancel_at_period_end: false, cancel_at: null,
  items: { data: [{ price: { id: 'price_test' }, current_period_end: T() + 20 * DAY }] }, ...o,
});

// ---------- tiny HTTP harness ----------
async function call(h, { method = 'POST', body = {}, headers = {}, url = '/api/x', cookie = '', raw } = {}) {
  const hd = { host: 'example.test', 'content-type': 'application/json', origin: 'https://example.test', ...headers };
  if (cookie) hd.cookie = cookie;
  const req = { method, url, headers: hd, body: raw !== undefined ? raw : body, socket: {} };
  const out = { status: 0, headers: {}, body: '' };
  const res = { statusCode: 200, setHeader(k, v) { out.headers[k.toLowerCase()] = v; }, getHeader(k) { return out.headers[k.toLowerCase()]; }, end(b) { out.status = this.statusCode; out.body = b; } };
  await h(req, res);
  out.json = out.body ? JSON.parse(out.body) : null;
  return out;
}
const cookieOf = (r, name) => { const c = [].concat(r.headers['set-cookie'] || []).find((x) => x.startsWith(name + '=')); return c ? c.split(';')[0] : ''; };
const signed = (event) => {
  const payload = JSON.stringify(event);
  return { payload, header: real.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET }) };
};
const evt = (type, object, id) => ({ id: id || 'evt_' + Math.random().toString(36).slice(2), object: 'event', type, data: { object } });
const hook = (e, badSig) => { const s = signed(e); return call(require('../api/stripe-webhook'), { raw: Buffer.from(s.payload), headers: { 'stripe-signature': badSig ? 't=1,v1=bad' : s.header } }); };

const tests = [];
const test = (n, f) => tests.push([n, f]);

const { accessState, GRACE_SECONDS } = require('../api/_lib/subs');
const { paymentsStatus } = require('../api/_lib/config');
const { emailHash } = require('../api/_lib/crypto');

test('payments gate: off by default, live key locked', () => {
  const save = { ...process.env };
  process.env.PAYMENTS_ENABLED = 'false'; assert.equal(paymentsStatus().enabled, false);
  process.env.PAYMENTS_ENABLED = 'true'; assert.equal(paymentsStatus().enabled, true);
  process.env.STRIPE_SECRET_KEY = 'sk_live_abc'; assert.equal(paymentsStatus().reason, 'live_locked');
  process.env.ALLOW_LIVE_PAYMENTS = 'true'; assert.equal(paymentsStatus().enabled, true);
  process.env.SESSION_SECRET = 'short'; assert.equal(paymentsStatus().reason, 'weak_session_secret');
  Object.assign(process.env, save); delete process.env.ALLOW_LIVE_PAYMENTS;
});

test('access rules: active, canceled-in-paid-period, grace 3 days, then suspended', () => {
  const now = T(), base = { periodEnd: now + 10 * DAY, cancelAt: 0, cancelAtPeriodEnd: false, syncedAt: now };
  assert.deepEqual(accessState({ ...base, status: 'active' }, now).state, 'active');
  const c = { ...base, status: 'active', cancelAtPeriodEnd: true };
  assert.equal(accessState(c, now).access, true);
  assert.equal(accessState(c, now).state, 'canceling');
  assert.equal(accessState(c, now + 11 * DAY).access, false);                       // paid period over
  assert.equal(accessState({ ...base, status: 'canceled', cancelReason: 'cancellation_requested' }, now).access, true);
  assert.equal(accessState({ ...base, status: 'canceled', cancelReason: 'payment_failed' }, now).access, false);
  assert.equal(accessState({ ...base, status: 'canceled' }, now).access, false);
  const pd = { ...base, status: 'past_due', pastDueSince: now };
  assert.equal(accessState(pd, now + 2 * DAY).state, 'grace');
  assert.equal(accessState(pd, now + GRACE_SECONDS - 5).access, true);
  assert.equal(accessState(pd, now + GRACE_SECONDS + 5).access, false);
  for (const s of ['unpaid', 'incomplete', 'incomplete_expired', 'paused']) assert.equal(accessState({ ...base, status: s }, now).access, false);
});

test('webhook: bad signature rejected; valid one stored; duplicate ignored', async () => {
  subs.set('sub_1', mkSub()); customers.set('cus_1', { id: 'cus_1', email: 'Fan@Example.com' });
  assert.equal((await hook(evt('customer.subscription.created', mkSub()), true)).status, 400);
  const e = evt('customer.subscription.created', mkSub(), 'evt_fixed');
  assert.equal((await hook(e)).status, 200);
  const rec = await globalThis.__GM_REDIS__.get('cust:cus_1');
  assert.equal(rec.status, 'active'); assert.equal(rec.eh, emailHash('fan@example.com'));
  assert.ok(!JSON.stringify(rec).includes('example.com'), 'no plaintext email stored');
  assert.equal((await hook(e)).json.duplicate, true);
});

test('webhook: other products in the Stripe account are ignored', async () => {
  const other = mkSub({ id: 'sub_other', customer: 'cus_other', items: { data: [{ price: { id: 'price_other' }, current_period_end: T() + DAY }] } });
  subs.set('sub_other', other);
  assert.equal((await hook(evt('customer.subscription.created', other))).status, 200);
  assert.equal(await globalThis.__GM_REDIS__.get('cust:cus_other'), null);
});

test('webhook: re-fetches from Stripe, so a stale "canceled" payload cannot revoke an active sub', async () => {
  subs.set('sub_1', mkSub({ status: 'active' }));
  await hook(evt('customer.subscription.deleted', mkSub({ status: 'canceled' })));
  assert.equal((await globalThis.__GM_REDIS__.get('cust:cus_1')).status, 'active');
});

test('checkout → success page: needs matching cookie, then grants a session', async () => {
  const c = await call(require('../api/create-checkout-session'));
  assert.equal(c.status, 200); assert.equal(lastCreate.mode, 'subscription');
  assert.equal(lastCreate.line_items[0].price, 'price_test');
  const nonce = decodeURIComponent(cookieOf(c, 'gm_co').split('=')[1]);
  sessions.set('cs_test_paid0123456789', { id: 'cs_test_paid0123456789', mode: 'subscription', status: 'complete', subscription: 'sub_1', client_reference_id: nonce, customer_details: { email: 'fan@example.com' } });
  const status = require('../api/checkout-status');
  const body = { sessionId: 'cs_test_paid0123456789' };
  assert.equal((await call(status, { body })).status, 403);                                          // no cookie: URL alone proves nothing
  assert.equal((await call(status, { body, cookie: 'gm_co=wrong' })).status, 403);                  // someone else's browser
  const ok = await call(status, { body, cookie: cookieOf(c, 'gm_co') });
  assert.equal(ok.status, 200); assert.equal(ok.json.access, true);
  const sid = cookieOf(ok, 'gm_sid'); assert.ok(sid);
  assert.ok(!JSON.stringify(ok.json).includes('cus_'), 'no Stripe ids leak to the browser');
  const ent = await call(require('../api/entitlement'), { method: 'GET', cookie: sid });
  assert.equal(ent.json.access, true); assert.equal(ent.json.signedIn, true);
  // already subscribed → second checkout refused
  assert.equal((await call(require('../api/create-checkout-session'), { cookie: sid })).status, 409);
});

test('checkout-status: unpaid/incomplete session is "pending", never access', async () => {
  const nonce = 'n'.repeat(20);
  sessions.set('cs_test_open0123456789', { id: 'cs_test_open0123456789', mode: 'subscription', status: 'open', subscription: null, client_reference_id: nonce });
  const r = await call(require('../api/checkout-status'), { body: { sessionId: 'cs_test_open0123456789' }, cookie: 'gm_co=' + nonce });
  assert.equal(r.json.pending, true); assert.ok(!cookieOf(r, 'gm_sid'));
});

test('entitlement: forged / localStorage-style claims give nothing', async () => {
  const ent = require('../api/entitlement');
  assert.equal((await call(ent, { method: 'GET' })).json.access, false);
  assert.equal((await call(ent, { method: 'GET', cookie: 'gm_sid=' + 'A'.repeat(43) })).json.access, false);
  assert.equal((await call(ent, { method: 'GET', cookie: 'gm_sid=nope' })).json.access, false);
});

test('payment failure: 3-day grace, then suspended; recovers when paid', async () => {
  const r = globalThis.__GM_REDIS__;
  subs.set('sub_1', mkSub({ status: 'past_due' }));
  await hook(evt('invoice.payment_failed', { subscription: 'sub_1' }));
  let rec = await r.get('cust:cus_1'); assert.equal(rec.status, 'past_due'); assert.ok(rec.pastDueSince > 0);
  const sess = await login();
  assert.equal((await ent(sess)).state, 'grace');
  await r.set('cust:cus_1', { ...rec, pastDueSince: T() - 3 * DAY - 60, syncedAt: T() });  // 3 days + 1 min later
  assert.equal((await ent(sess)).access, false);
  assert.equal((await ent(sess)).state, 'past_due');
  assert.equal((await ent(sess)).hasCustomer, true);                                         // can still open the portal to fix the card
  subs.set('sub_1', mkSub({ status: 'active' }));
  await hook(evt('invoice.paid', { parent: { subscription_details: { subscription: 'sub_1' } } })); // newer invoice shape
  assert.equal((await ent(sess)).access, true);
});

test('cancel: keeps access to period end, loses it after', async () => {
  const r = globalThis.__GM_REDIS__, sess = await login();
  subs.set('sub_1', mkSub({ cancel_at_period_end: true }));
  await hook(evt('customer.subscription.updated', mkSub()));
  let e = await ent(sess); assert.equal(e.access, true); assert.equal(e.cancelling, true);
  const rec = await r.get('cust:cus_1');
  await r.set('cust:cus_1', { ...rec, periodEnd: T() - 10, syncedAt: T() });
  e = await ent(sess); assert.equal(e.access, false);
  subs.set('sub_1', mkSub({ status: 'active' })); await hook(evt('customer.subscription.updated', mkSub())); // reset
});

test('old-style Stripe payload (current_period_end on subscription) also works', async () => {
  const old = mkSub({ current_period_end: T() + 5 * DAY, items: { data: [{ price: { id: 'price_test' } }] } });
  subs.set('sub_1', old); await hook(evt('customer.subscription.updated', old));
  assert.ok(Math.abs((await globalThis.__GM_REDIS__.get('cust:cus_1')).periodEnd - (T() + 5 * DAY)) < 3);
  subs.set('sub_1', mkSub());
  await hook(evt('customer.subscription.updated', mkSub()));
});

async function resetLimits() {
  const R = globalThis.__GM_REDIS__, eh = emailHash('fan@example.com'), h = require('../api/_lib/crypto').sha256;
  for (const k of ['rr-cool:' + eh, 'rr-email:' + eh, 'rr-ip:unknown', 'rv-ip:unknown']) await R.del('rl:' + k.split(':')[0] + ':' + h(k.split(':')[1]));
}
async function login() {
  mailed = []; await resetLimits();
  await call(require('../api/restore-request'), { body: { email: 'fan@example.com' } });
  const code = mailed[mailed.length - 1].code;
  const v = await call(require('../api/restore-verify'), { body: { email: 'fan@example.com', code } });
  return cookieOf(v, 'gm_sid');
}
const ent = async (cookie) => (await call(require('../api/entitlement'), { method: 'GET', cookie, url: '/api/entitlement?refresh=1' })).json;

test('restore: generic answer, real code required, single use, limited tries', async () => {
  const rq = require('../api/restore-request'), rv = require('../api/restore-verify'), R = globalThis.__GM_REDIS__;
  mailed = []; await resetLimits();
  const a = await call(rq, { body: { email: 'nobody@example.com' } });
  assert.equal(a.status, 200); assert.equal(mailed.length, 0);                    // unknown email: same reply, no mail
  const b = await call(rq, { body: { email: ' Fan@Example.com ' } });
  assert.deepEqual(b.json, a.json); assert.equal(mailed.length, 1);              // known email: same reply + mail
  const code = mailed[0].code;
  assert.equal((await call(rv, { body: { email: 'fan@example.com', code: code === '000000' ? '111111' : '000000' } })).status, 400);
  const good = await call(rv, { body: { email: 'fan@example.com', code } });
  assert.equal(good.status, 200); assert.ok(cookieOf(good, 'gm_sid'));
  assert.equal((await call(rv, { body: { email: 'fan@example.com', code } })).status, 400);   // reuse fails
  // brute force: after 5 wrong guesses even the right code is dead
  await resetLimits();
  await call(rq, { body: { email: 'fan@example.com' } });
  const c2 = mailed[mailed.length - 1].code;
  for (let i = 0; i < 5; i++) await call(rv, { body: { email: 'fan@example.com', code: c2 === '123456' ? '654321' : '123456' } });
  assert.equal((await call(rv, { body: { email: 'fan@example.com', code: c2 } })).status, 400);
  // cooldown: immediate second request sends nothing
  const before = mailed.length;
  await call(rq, { body: { email: 'fan@example.com' } });
  assert.equal(mailed.length, before);
});

test('portal + logout need a real session', async () => {
  const portal = require('../api/create-portal-session'), out = require('../api/logout');
  assert.equal((await call(portal)).status, 401);
  assert.equal((await call(portal, { cookie: 'gm_sid=' + 'B'.repeat(43) })).status, 401);
  const sess = await login();
  const p = await call(portal, { cookie: sess });
  assert.equal(p.status, 200); assert.equal(lastPortal.customer, 'cus_1'); assert.ok(lastPortal.return_url.startsWith('https://example.test'));
  await call(out, { cookie: sess });
  assert.equal((await call(portal, { cookie: sess })).status, 401);                // session really destroyed
});

test('device cap: only the 5 newest sessions survive', async () => {
  const s = []; for (let i = 0; i < 7; i++) s.push(await login());
  assert.equal((await ent(s[0])).signedIn, false); assert.equal((await ent(s[6])).signedIn, true);
});

test('CSRF: wrong origin / non-JSON posts rejected', async () => {
  const portal = require('../api/create-portal-session');
  assert.equal((await call(portal, { headers: { origin: 'https://evil.test' } })).status, 403);
  assert.equal((await call(portal, { headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await call(portal, { headers: { origin: '', 'sec-fetch-site': 'cross-site' } })).status, 403);
});

test('payments off → every endpoint refuses and nothing is touched', async () => {
  process.env.PAYMENTS_ENABLED = 'false';
  assert.deepEqual((await call(require('../api/entitlement'), { method: 'GET' })).json, { enabled: false });
  assert.equal((await call(require('../api/create-checkout-session'))).status, 503);
  assert.equal((await hook(evt('x', {}))).status, 503);
  process.env.PAYMENTS_ENABLED = 'true';
});

(async () => {
  let failed = 0;
  for (const [n, f] of tests) {
    try { await f(); console.log('  ✓', n); } catch (e) { failed++; console.log('  ✗', n, '\n    ', e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n     ') : e); }
  }
  console.log(failed ? `\n${failed} FAILED` : `\nAll ${tests.length} tests passed`);
  process.exit(failed ? 1 : 0);
})();
