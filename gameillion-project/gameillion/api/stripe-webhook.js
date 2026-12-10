'use strict';
// POST /api/stripe-webhook — Stripe tells us about subscription changes.
// The signature is verified against the RAW body. For every relevant event we re-fetch the
// subscription from Stripe instead of trusting the payload, so out-of-order delivery can't corrupt state.
const { send, HttpError } = require('./_lib/http');
const { env, paymentsStatus } = require('./_lib/config');
const { getStripe } = require('./_lib/stripe');
const { getRedis } = require('./_lib/redis');
const { emailHash } = require('./_lib/crypto');
const { idOf, upsertSubscription } = require('./_lib/subs');

async function rawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body);
  if (req.body && typeof req.body === 'object') throw new HttpError(400, 'body_already_parsed');
  const chunks = [];
  for await (const c of req) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
  return Buffer.concat(chunks);
}

async function freshSub(subOrId) {
  const id = idOf(subOrId);
  try { return await getStripe().subscriptions.retrieve(id); }
  catch (e) { if (e && e.code === 'resource_missing' && typeof subOrId === 'object') return subOrId; throw e; }
}

async function handle(event) {
  const o = event.data.object;
  switch (event.type) {
    case 'checkout.session.completed': {
      if (o.mode !== 'subscription' || !o.subscription) return;
      await upsertSubscription(await freshSub(o.subscription), { email: (o.customer_details && o.customer_details.email) || o.customer_email });
      return;
    }
    case 'invoice.paid':
    case 'invoice.payment_succeeded':
    case 'invoice.payment_failed':
    case 'invoice.payment_action_required': {
      const sid = o.subscription || (o.parent && o.parent.subscription_details && o.parent.subscription_details.subscription);
      if (sid) await upsertSubscription(await freshSub(sid));
      return;
    }
    case 'customer.updated': { // keep email → subscription mapping right if the customer changes their email
      const r = getRedis(), prev = await r.get('cust:' + o.id);
      if (!prev || !o.email) return;
      const eh = emailHash(o.email);
      if (eh === prev.eh) return;
      await r.set('cust:' + o.id, { ...prev, eh });
      await r.sadd('email:' + eh, o.id);
      if (prev.eh) await r.srem('email:' + prev.eh, o.id);
      return;
    }
    default:
      if (event.type.startsWith('customer.subscription.')) await upsertSubscription(await freshSub(o));
  }
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return send(res, 405, { error: 'method_not_allowed' }); }
  const ps = paymentsStatus();
  if (!ps.enabled) return send(res, 503, { error: 'payments_off' });
  let event;
  try {
    const sig = req.headers['stripe-signature'];
    if (!sig) throw new HttpError(400, 'no_signature');
    event = getStripe().webhooks.constructEvent(await rawBody(req), sig, env('STRIPE_WEBHOOK_SECRET'));
  } catch (e) {
    console.error('[webhook] rejected:', e && (e.code || e.message));
    return send(res, e instanceof HttpError ? e.status : 400, { error: 'invalid_webhook' });
  }
  try {
    const r = getRedis();
    // Idempotency: Stripe may deliver the same event more than once.
    const first = await r.set('evt:' + event.id, 1, { nx: true, ex: 7 * 24 * 3600 });
    if (!first) return send(res, 200, { received: true, duplicate: true });
    try { await handle(event); }
    catch (e) { await r.del('evt:' + event.id); throw e; } // let Stripe retry
    return send(res, 200, { received: true });
  } catch (e) {
    console.error('[webhook] handler failed:', event.type, e && e.message);
    return send(res, 500, { error: 'handler_failed' });
  }
};

// Vercel: give us the untouched request body so the signature can be verified.
module.exports.config = { api: { bodyParser: false } };
