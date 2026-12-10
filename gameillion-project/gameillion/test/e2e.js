'use strict';
// Full-stack test: real API handlers behind a real local HTTP server + the real index.html running in jsdom
// with a per-"device" cookie jar. FAKE: Stripe, Redis, email. (Real Stripe is exercised only by your own test-mode run.)
//   npm install && npm run test:e2e
const assert = require('assert'), http = require('http'), fs = require('fs'), path = require('path');
const Stripe = require('stripe');
let JSDOM, VirtualConsole;
try { ({ JSDOM, VirtualConsole } = require('jsdom')); } catch { console.log('jsdom not installed (npm install) – skipping e2e'); process.exit(0); }

Object.assign(process.env, {
  PAYMENTS_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_abc', STRIPE_PRICE_ID: 'price_test',
  STRIPE_WEBHOOK_SECRET: 'whsec_testsecret', SESSION_SECRET: 'y'.repeat(40), SITE_URL: '',
});
delete process.env.SITE_URL;

// ---- fakes ----
const store = new Map(), exp = new Map();
const live = (k) => { if (exp.has(k) && exp.get(k) <= Date.now()) { store.delete(k); exp.delete(k); } return store.has(k); };
const R = globalThis.__GM_REDIS__ = {
  async get(k) { return live(k) ? store.get(k) : null; },
  async set(k, v, o = {}) { if (o.nx && live(k)) return null; store.set(k, v); if (o.ex) exp.set(k, Date.now() + o.ex * 1000); else if (!o.keepTtl) exp.delete(k); return 'OK'; },
  async del(k) { const h = live(k); store.delete(k); exp.delete(k); return h ? 1 : 0; },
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
  async zrange(k, a, b) { if (!live(k)) return []; return [...store.get(k)].sort((x, y) => x[1] - y[1]).map((x) => x[0]).slice(a, b + 1); },
  async zrem(k, ...m) { if (live(k)) m.forEach((x) => store.get(k).delete(x)); },
};
const real = new Stripe('sk_test_abc'), T = () => Math.floor(Date.now() / 1000), DAY = 86400;
const subs = new Map(), sessions = new Map(), customers = new Map([['cus_1', { id: 'cus_1', email: 'fan@example.com' }]]);
let lastCreate, lastPortal; const mailed = [];
globalThis.__GM_MAIL__ = async (to, code) => { mailed.push({ to, code }); };
globalThis.__GM_STRIPE__ = {
  webhooks: real.webhooks,
  customers: { async retrieve(id) { return customers.get(id); } },
  subscriptions: { async retrieve(id) { return subs.get(id); }, async list({ customer }) { return { data: [...subs.values()].filter((s) => s.customer === customer) }; } },
  checkout: { sessions: { async create(p) { lastCreate = p; return { id: 'cs_test_e2e0123456789', url: 'https://checkout.stripe.test/pay/cs_test_e2e0123456789' }; }, async retrieve(id) { return sessions.get(id); } } },
  billingPortal: { sessions: { async create(p) { lastPortal = p; return { url: 'https://billing.stripe.test/session/xyz' }; } } },
};
const mkSub = (o = {}) => ({ id: 'sub_1', customer: 'cus_1', status: 'active', created: T(), cancel_at_period_end: false, cancel_at: null, items: { data: [{ price: { id: 'price_test' }, current_period_end: T() + 25 * DAY }] }, ...o });

// ---- local server that behaves like Vercel for /api/* ----
const root = path.join(__dirname, '..'), html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/' || u.pathname === '/index.html') { res.setHeader('Content-Type', 'text/html'); return res.end(html); }
  const m = /^\/api\/([a-z-]+)$/.exec(u.pathname);
  if (!m || !fs.existsSync(path.join(root, 'api', m[1] + '.js'))) { res.statusCode = 404; return res.end('nf'); }
  const h = require(path.join(root, 'api', m[1] + '.js'));
  if (m[1] !== 'stripe-webhook' && /json/.test(req.headers['content-type'] || '')) { // Vercel parses JSON unless bodyParser:false
    const c = []; for await (const x of req) c.push(x); try { req.body = JSON.parse(Buffer.concat(c).toString() || '{}'); } catch { req.body = undefined; }
  }
  return h(req, res);
});

class Jar {
  constructor() { this.c = {}; }
  absorb(r) { for (const sc of r.headers.getSetCookie()) { const [kv] = sc.split(';'), i = kv.indexOf('='), k = kv.slice(0, i), v = kv.slice(i + 1); if (/Max-Age=0/i.test(sc)) delete this.c[k]; else this.c[k] = v; } }
  header() { return Object.entries(this.c).map(([k, v]) => k + '=' + v).join('; '); }
}
let base;
async function jfetch(jar, url, o = {}) {
  const r = await fetch(new URL(url, base), { ...o, headers: { Origin: base, ...(o.body && typeof o.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...(o.headers || {}), Cookie: jar.header() } });
  jar.absorb(r); return r;
}
const ent = async (jar) => (await jfetch(jar, '/api/entitlement')).json();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(f, ms = 6000) { const t = Date.now(); for (;;) { try { const v = f(); if (v) return v; } catch {} if (Date.now() - t > ms) throw new Error('timeout waiting for: ' + f.toString().slice(0, 80)); await sleep(50); } }
const hook = async (type, object) => {
  const e = { id: 'evt_' + Math.random().toString(36).slice(2), object: 'event', type, data: { object } }, payload = JSON.stringify(e);
  const sig = real.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET });
  return fetch(base + '/api/stripe-webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': sig }, body: payload });
};

async function browser(jar, urlPath = '/') {
  const calls = [], errs = [], vc = new VirtualConsole();
  vc.on('jsdomError', (e) => { if (!/navigation/i.test(e.message)) errs.push(e.message.slice(0, 160)); });
  const ctx = new Proxy(function () {}, { get: (t, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => ctx), apply: () => ctx, set: () => true });
  const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, url: base + urlPath, virtualConsole: vc, beforeParse(w) {
    w.HTMLCanvasElement.prototype.getContext = () => ctx; w.matchMedia = () => ({ matches: true, addEventListener() {}, addListener() {} });
    w.scrollTo = () => {}; w.ResizeObserver = class { observe() {} disconnect() {} };
    w.fetch = async (p, o = {}) => { const r = await jfetch(jar, p, o); const c = r.clone(); let j = null; try { j = await c.json(); } catch {} calls.push({ p, status: r.status, j }); return r; };
  } });
  const w = dom.window, d = w.document;
  await until(() => calls.some((c) => c.p.includes('entitlement')), 8000); await sleep(150);
  return { w, d, calls, errs, close: () => w.close(), $: (s) => d.querySelector(s), text: () => d.body.textContent };
}

const results = []; const test = (n, f) => results.push([n, f]);
const jarA = new Jar(), jarB = new Jar();

test('payments OFF: original behaviour (buttons disabled, endpoints refuse) and the DAILY game still plays', async () => {
  process.env.PAYMENTS_ENABLED = 'false';
  const b = await browser(new Jar());
  assert.equal(b.$('#ul').disabled, true); assert.equal(b.$('#ul').textContent, 'UNLOCK UNLIMITED');
  assert.equal((await jfetch(new Jar(), '/api/create-checkout-session', { method: 'POST', body: '{}' })).status, 503);
  b.$('#bg').click(); await until(() => /PROMPT 1 OF 7/.test(b.text()), 8000);
  b.$('#ip').value = b.w.eval('BANK[QS[S.ans.length]].a[0].split("|")[0]'); b.$('#ip').dispatchEvent(new b.w.Event('input')); b.$('#go').click();
  await until(() => JSON.parse(b.w.localStorage.getItem('gm2') || '{}').ans?.length === 1, 8000);
  assert.deepEqual(b.errs, []); b.close(); process.env.PAYMENTS_ENABLED = 'true';
});

test('1-2 Checkout session created from the UI (subscription mode, server-side price, no trial)', async () => {
  const b = await browser(jarA);
  assert.equal(b.$('#ul').disabled, false);
  b.$('#ul').click(); await until(() => b.d.getElementById('pwbuy'));
  assert.match(b.d.getElementById('paywall').textContent, /TEST MODE/); assert.match(b.d.getElementById('paywall').textContent, /renewing automatically/);
  b.$('#pwbuy').click(); await until(() => b.calls.some((c) => c.p.includes('create-checkout-session') && c.status === 200));
  assert.equal(lastCreate.mode, 'subscription'); assert.equal(lastCreate.line_items[0].price, 'price_test');
  assert.ok(!('trial_period_days' in (lastCreate.subscription_data || {})), 'no free trial');
  assert.ok(jarA.c.gm_co, 'checkout-binding cookie set'); assert.ok(!jarA.c.gm_sid, 'NOT signed in yet');
  assert.equal((await ent(jarA)).access, false);
  b.close();
});

test('success URL alone / wrong browser unlocks nothing', async () => {
  const id = 'cs_test_e2e0123456789';
  sessions.set(id, { id, mode: 'subscription', status: 'complete', subscription: 'sub_1', client_reference_id: lastCreate.client_reference_id, customer_details: { email: 'fan@example.com' } });
  subs.set('sub_1', mkSub());
  const attacker = new Jar(); // knows the session id but not the cookie
  const r = await jfetch(attacker, '/api/checkout-status', { method: 'POST', body: JSON.stringify({ sessionId: id }) });
  assert.equal(r.status, 403); assert.equal((await ent(attacker)).access, false);
  const b = await browser(attacker, '/?checkout=success&session_id=' + id); await sleep(500);
  assert.equal(b.$('#ul').textContent, 'UNLOCK UNLIMITED'); b.close();
});

test('3-4 webhook (signed, raw body over HTTP) records the subscription; bad signature rejected', async () => {
  const bad = await fetch(base + '/api/stripe-webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': 't=1,v1=bad' }, body: '{}' });
  assert.equal(bad.status, 400);
  const ok = await hook('checkout.session.completed', sessions.get('cs_test_e2e0123456789'));
  assert.equal(ok.status, 200); assert.equal((await R.get('cust:cus_1')).status, 'active');
});

test('4-6 returning from Stripe unlocks; persists across refresh; entitlement verified server-side', async () => {
  const b = await browser(jarA, '/?checkout=success&session_id=cs_test_e2e0123456789');
  await until(() => /Unlimited is active/.test(b.d.getElementById('paywall')?.textContent || ''), 15000);
  assert.ok(jarA.c.gm_sid); assert.equal(b.w.location.search, '', 'URL cleaned'); b.close();
  const r = await browser(jarA, '/');                       // "refresh": brand-new page, empty localStorage
  assert.equal(r.$('#ul').textContent, 'PLAY UNLIMITED');
  const e = await ent(jarA); assert.equal(e.access, true); assert.ok(!JSON.stringify(e).includes('cus_'));
  r.$('#ul').click(); await until(() => /UNLIMITED · ROUND 1/.test(r.text()), 8000); assert.deepEqual(r.errs, []); r.close();
});

test('7 Customer Portal opens from the Unlimited page', async () => {
  const b = await browser(jarA, '/#/unlimited'); await until(() => /Your subscription is active/.test(b.text()));
  b.d.querySelector('[data-act=manage]').click(); await until(() => b.calls.some((c) => c.p.includes('portal') && c.status === 200));
  assert.equal(lastPortal.customer, 'cus_1'); assert.match(lastPortal.return_url, /\?portal=return$/); b.close();
});

test('11 email restore on a second device through the UI (code needed; email alone is useless)', async () => {
  const b = await browser(jarB); assert.equal(b.$('#ul').textContent, 'UNLOCK UNLIMITED');
  b.$('#ul').click(); await until(() => b.d.getElementById('pwrs')); b.d.getElementById('pwrs').click();
  await until(() => b.d.getElementById('rse')); b.d.getElementById('rse').value = 'fan@example.com';
  b.d.getElementById('rsf').dispatchEvent(new b.w.Event('submit', { cancelable: true }));
  await until(() => b.d.getElementById('rsc')); assert.equal(mailed.length, 1); assert.equal(mailed[0].to, 'fan@example.com');
  assert.equal((await ent(jarB)).access, false, 'still nothing before the code');
  b.d.getElementById('rsc').value = '000000' === mailed[0].code ? '111111' : '000000';
  b.d.getElementById('rsf').dispatchEvent(new b.w.Event('submit', { cancelable: true }));
  await until(() => /didn’t work/.test(b.d.getElementById('pwn').textContent));
  b.d.getElementById('rsc').value = mailed[0].code; b.d.getElementById('rsf').dispatchEvent(new b.w.Event('submit', { cancelable: true }));
  await until(() => b.$('#ul').textContent === 'PLAY UNLIMITED'); assert.equal((await ent(jarB)).access, true); b.close();
});

test('8-9 cancelling keeps access (and says so) until the paid period ends', async () => {
  subs.set('sub_1', mkSub({ cancel_at_period_end: true, cancellation_details: { reason: 'cancellation_requested' } }));
  assert.equal((await hook('customer.subscription.updated', mkSub())).status, 200);
  const e = await ent(jarA); assert.equal(e.access, true); assert.equal(e.state, 'canceling');
  const b = await browser(jarA, '/#/unlimited'); await until(() => /won’t renew/.test(b.text())); b.close();
});

test('10 after the paid period ends, access is gone', async () => {
  const past = { items: { data: [{ price: { id: 'price_test' }, current_period_end: T() - 100 }] } };
  subs.set('sub_1', mkSub({ status: 'canceled', cancel_at_period_end: true, cancellation_details: { reason: 'cancellation_requested' }, ...past }));
  assert.equal((await hook('customer.subscription.deleted', mkSub())).status, 200);
  assert.equal((await ent(jarA)).access, false); assert.equal((await ent(jarB)).access, false);
  const b = await browser(jarA, '/#/unlimited'); await until(() => /NOT ACTIVE/.test(b.text()));
  assert.equal(b.$('#ul').textContent, 'UNLOCK UNLIMITED'); b.close();
});

test('12 failed payment: 3-day grace, then paused; recovers on payment', async () => {
  subs.set('sub_1', mkSub({ status: 'past_due' }));
  assert.equal((await hook('invoice.payment_failed', { subscription: 'sub_1' })).status, 200);
  let e = await ent(jarA); assert.equal(e.access, true); assert.equal(e.state, 'grace');
  let b = await browser(jarA, '/#/unlimited'); await until(() => /PAYMENT PROBLEM/.test(b.text())); b.close();
  const rec = await R.get('cust:cus_1'); await R.set('cust:cus_1', { ...rec, pastDueSince: T() - 3 * DAY - 120, syncedAt: T() });
  e = await ent(jarA); assert.equal(e.access, false); assert.equal(e.state, 'past_due');
  b = await browser(jarA, '/#/unlimited'); await until(() => /PAUSED/.test(b.text())); assert.ok(b.d.querySelector('[data-act=manage]')); b.close();
  subs.set('sub_1', mkSub()); await hook('invoice.paid', { subscription: 'sub_1' });
  assert.equal((await ent(jarA)).access, true);
});

test('sign out of one device leaves the other signed in', async () => {
  assert.equal((await jfetch(jarB, '/api/logout', { method: 'POST', body: '{}' })).status, 200);
  assert.equal((await ent(jarB)).signedIn, false); assert.equal((await ent(jarA)).access, true);
});

server.listen(0, '127.0.0.1', async () => {
  base = 'http://127.0.0.1:' + server.address().port; let failed = 0;
  for (const [n, f] of results) { try { await f(); console.log('  ✓', n); } catch (e) { failed++; console.log('  ✗', n, '\n     ', (e.stack || e).toString().split('\n').slice(0, 3).join('\n      ')); } }
  console.log(failed ? `\n${failed} FAILED` : `\nAll ${results.length} e2e tests passed`);
  server.close(); process.exit(failed ? 1 : 0);
});
