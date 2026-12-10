'use strict';
// Subscription records, access rules and device sessions.
//
// Redis keys (no plaintext emails are stored):
//   cust:{stripeCustomerId}  -> subscription record (status, period end, ...)
//   email:{emailHash}        -> set of Stripe customer ids that used that email at checkout
//   sess:{sha256(token)}     -> { eh, t }  one per signed-in device (TTL, sliding)
//   sessidx:{emailHash}      -> zset of session hashes (caps devices per subscription)
//   rc:{emailHash}           -> pending one-time restore code (hashed), 10 min
//   revoked:{customerId}     -> manual kill-switch you can set from the Upstash console
const { env } = require('./config');
const { getRedis } = require('./redis');
const { getStripe } = require('./stripe');
const { sha256, randomToken, emailHash } = require('./crypto');

const GRACE_SECONDS = 3 * 24 * 60 * 60;   // past_due keeps Unlimited for 3 days
const SESSION_TTL = 60 * 24 * 60 * 60;    // 60 days, sliding
const MAX_SESSIONS = 5;                   // devices per subscription (limits sharing)
const STALE_SECONDS = 6 * 60 * 60;        // re-verify with Stripe if our copy is older than this
const nowSec = () => Math.floor(Date.now() / 1000);
const idOf = (x) => (x && typeof x === 'object' ? x.id : x);

// Stripe moved current_period_end from the subscription to its items in newer API versions; support both.
function periodEndOf(sub) {
  if (Number.isFinite(sub.current_period_end)) return sub.current_period_end;
  const ends = ((sub.items && sub.items.data) || []).map((i) => i.current_period_end).filter(Number.isFinite);
  return ends.length ? Math.max(...ends) : 0;
}

// Ignore anything in the Stripe account that is not the Gameillion Unlimited price.
function isOurSub(sub) {
  const pid = env('STRIPE_PRICE_ID');
  return ((sub.items && sub.items.data) || []).some((i) => (i.price && i.price.id === pid) || (i.plan && i.plan.id === pid));
}

function recordFrom(sub, prev, eh) {
  const now = nowSec();
  return {
    cid: idOf(sub.customer),
    sid: sub.id,
    eh: eh || (prev && prev.eh) || null,
    status: sub.status,
    periodEnd: periodEndOf(sub),
    cancelAt: sub.cancel_at || 0,
    cancelAtPeriodEnd: !!sub.cancel_at_period_end,
    cancelReason: (sub.cancellation_details && sub.cancellation_details.reason) || null,
    // Grace clock starts the first time we see the subscription as past_due and resets when it recovers.
    pastDueSince: sub.status === 'past_due' ? ((prev && prev.status === 'past_due' && prev.pastDueSince) || now) : 0,
    syncedAt: now,
  };
}

// THE access rule. Pure function of the stored record + the clock.
function accessState(rec, now = nowSec()) {
  if (!rec) return { access: false, state: 'none', until: 0 };
  const cancelling = !!rec.cancelAtPeriodEnd || (rec.cancelAt > 0 && rec.cancelAt > now);
  const paidUntil = rec.cancelAt > now ? rec.cancelAt : rec.periodEnd;
  switch (rec.status) {
    case 'active':
    case 'trialing':
      if (!cancelling) return { access: true, state: 'active', until: rec.periodEnd };
      // Canceled but still inside the period they already paid for.
      return now < paidUntil ? { access: true, state: 'canceling', until: paidUntil } : { access: false, state: 'ended', until: paidUntil };
    case 'past_due': {
      // Payment failed: keep access for 3 days while Stripe retries, then suspend.
      const graceEnds = (rec.pastDueSince || rec.syncedAt || now) + GRACE_SECONDS;
      return now < graceEnds ? { access: true, state: 'grace', until: graceEnds } : { access: false, state: 'past_due', until: graceEnds };
    }
    case 'canceled':
      // Customer-requested cancellation that Stripe already finalised: honour the paid period.
      // (Payment-failure / dispute cancellations never get this.)
      if (rec.cancelReason === 'cancellation_requested' && rec.periodEnd > now) return { access: true, state: 'canceling', until: rec.periodEnd };
      return { access: false, state: 'canceled', until: rec.periodEnd };
    default: // unpaid, incomplete, incomplete_expired, paused
      return { access: false, state: rec.status || 'none', until: rec.periodEnd };
  }
}

async function upsertSubscription(sub, { email } = {}) {
  if (!isOurSub(sub)) return null;
  const r = getRedis();
  const cid = idOf(sub.customer);
  const prev = await r.get('cust:' + cid);
  let eh = email ? emailHash(email) : prev && prev.eh;
  if (!eh) {
    const c = await getStripe().customers.retrieve(cid);
    if (c && !c.deleted && c.email) eh = emailHash(c.email);
  }
  const rec = recordFrom(sub, prev, eh);
  // A late event for an OLD subscription must not revoke a newer, working one.
  if (prev && prev.sid !== sub.id && accessState(prev).access && !accessState(rec).access) return prev;
  await r.set('cust:' + cid, rec);
  if (eh) {
    await r.sadd('email:' + eh, cid);
    if (prev && prev.eh && prev.eh !== eh) await r.srem('email:' + prev.eh, cid);
  }
  return rec;
}

// Ask Stripe (the source of truth) for the customer's current subscription and store it.
async function syncCustomer(cid) {
  const list = await getStripe().subscriptions.list({ customer: cid, status: 'all', limit: 10 });
  const rank = (s) => ({ active: 5, trialing: 5, past_due: 4, unpaid: 2, paused: 2, incomplete: 1 }[s.status] || 0);
  const ours = list.data.filter(isOurSub).sort((a, b) => rank(b) - rank(a) || b.created - a.created);
  return ours.length ? upsertSubscription(ours[0]) : null;
}

const TERMINAL = new Set(['canceled', 'incomplete_expired']);

// What does this email (i.e. this device's signed-in identity) currently get?
async function getEntitlement(eh, { force = false } = {}) {
  const r = getRedis();
  const cids = (await r.smembers('email:' + eh)) || [];
  const now = nowSec();
  const out = [];
  for (const cid of cids) {
    let rec = await r.get('cust:' + cid);
    if (!rec) continue;
    const stale = now - (rec.syncedAt || 0) > STALE_SECONDS;
    if (!TERMINAL.has(rec.status) && (force || stale)) {
      try { rec = (await syncCustomer(cid)) || rec; } catch (e) { console.error('[sync]', cid, e && e.message); }
    }
    const revoked = await r.exists('revoked:' + cid);
    const st = revoked ? { access: false, state: 'revoked', until: 0 } : accessState(rec, now);
    out.push({ rec, cid, ...st });
  }
  if (!out.length) return { access: false, state: 'none', until: 0, hasCustomer: false, customerId: null };
  out.sort((a, b) => (b.access - a.access) || ((b.until || 0) - (a.until || 0)) || ((b.rec.syncedAt || 0) - (a.rec.syncedAt || 0)));
  const best = out[0];
  return { access: best.access, state: best.state, until: best.until || 0, cancelling: best.state === 'canceling', hasCustomer: true, customerId: best.cid };
}

// ---- device sessions ----
async function createSession(eh) {
  const r = getRedis();
  const token = randomToken(), h = sha256(token), t = Date.now(), zk = 'sessidx:' + eh;
  await r.set('sess:' + h, { eh, t }, { ex: SESSION_TTL });
  await r.zadd(zk, { score: t, member: h });
  await r.zremrangebyscore(zk, 0, t - SESSION_TTL * 1000);
  const n = await r.zcard(zk);
  if (n > MAX_SESSIONS) {
    const old = await r.zrange(zk, 0, n - MAX_SESSIONS - 1);
    for (const o of old) await r.del('sess:' + o);
    if (old.length) await r.zrem(zk, ...old);
  }
  await r.expire(zk, SESSION_TTL);
  return token;
}

async function getSession(token) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token || '')) return null;
  const r = getRedis(), key = 'sess:' + sha256(token);
  const s = await r.get(key);
  if (!s || !s.eh) return null;
  await r.expire(key, SESSION_TTL); // sliding expiry
  return s;
}

async function destroySession(token) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token || '')) return;
  const r = getRedis(), h = sha256(token), s = await r.get('sess:' + h);
  await r.del('sess:' + h);
  if (s && s.eh) await r.zrem('sessidx:' + s.eh, h);
}

// Shape returned to the browser. Never includes customer ids or other Stripe details.
function publicEntitlement(ps, ent, signedIn) {
  return {
    enabled: true, mode: ps.mode, signedIn,
    access: !!ent.access, state: ent.state, until: ent.until || 0,
    cancelling: !!ent.cancelling, hasCustomer: !!ent.hasCustomer,
  };
}

module.exports = {
  GRACE_SECONDS, SESSION_TTL, nowSec, idOf, isOurSub, accessState, upsertSubscription, syncCustomer,
  getEntitlement, createSession, getSession, destroySession, publicEntitlement,
};
