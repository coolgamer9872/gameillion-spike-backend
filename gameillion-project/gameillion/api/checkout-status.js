'use strict';
// POST /api/checkout-status {sessionId} — called by the success page.
// Visiting the success URL proves nothing. We ask Stripe directly, and only the browser that
// started the checkout (matching one-time cookie) can claim the result.
const { endpoint, send, parseCookies, setCookie, clearCookie, readJson, clientIp, HttpError } = require('./_lib/http');
const { getStripe } = require('./_lib/stripe');
const { allow } = require('./_lib/redis');
const { safeEqual } = require('./_lib/crypto');
const { idOf, upsertSubscription, accessState, getEntitlement, createSession, publicEntitlement, SESSION_TTL } = require('./_lib/subs');

module.exports = endpoint(async (req, res, ps) => {
  if (!(await allow('cstatus', clientIp(req), 60, 3600))) throw new HttpError(429, 'rate_limited');
  const { sessionId } = await readJson(req);
  if (!/^cs_(test|live)_[A-Za-z0-9]{10,200}$/.test(sessionId || '')) throw new HttpError(400, 'bad_session_id');
  const nonce = parseCookies(req).gm_co;
  if (!nonce) throw new HttpError(403, 'not_your_checkout');

  const stripe = getStripe();
  const cs = await stripe.checkout.sessions.retrieve(sessionId);
  if (!cs.client_reference_id || !safeEqual(cs.client_reference_id, nonce)) throw new HttpError(403, 'not_your_checkout');
  if (cs.mode !== 'subscription') throw new HttpError(400, 'bad_session');
  if (cs.status !== 'complete' || !cs.subscription) return send(res, 200, { pending: true });

  const sub = await stripe.subscriptions.retrieve(idOf(cs.subscription));
  const email = (cs.customer_details && cs.customer_details.email) || cs.customer_email;
  const rec = await upsertSubscription(sub, { email });
  if (!rec || !rec.eh) return send(res, 200, { pending: true });
  if (!accessState(rec).access) return send(res, 200, { pending: true }); // e.g. payment not settled yet

  const token = await createSession(rec.eh);
  setCookie(req, res, 'gm_sid', token, SESSION_TTL);
  clearCookie(req, res, 'gm_co');
  const ent = await getEntitlement(rec.eh);
  return send(res, 200, { ok: true, ...publicEntitlement(ps, ent, true) });
}, { post: true, needPayments: true });
