'use strict';
// POST /api/create-portal-session — Stripe-hosted page to cancel, update the card, see invoices.
const { endpoint, send, parseCookies, clientIp, HttpError } = require('./_lib/http');
const { env, siteUrl } = require('./_lib/config');
const { getStripe } = require('./_lib/stripe');
const { allow } = require('./_lib/redis');
const { getSession, getEntitlement } = require('./_lib/subs');

module.exports = endpoint(async (req, res) => {
  if (!(await allow('portal', clientIp(req), 20, 3600))) throw new HttpError(429, 'rate_limited');
  const sess = await getSession(parseCookies(req).gm_sid);
  if (!sess) throw new HttpError(401, 'not_signed_in');
  const ent = await getEntitlement(sess.eh);
  if (!ent.customerId) throw new HttpError(404, 'no_subscription');
  const params = { customer: ent.customerId, return_url: `${siteUrl(req)}/?portal=return` };
  if (env('STRIPE_PORTAL_CONFIG_ID')) params.configuration = env('STRIPE_PORTAL_CONFIG_ID');
  const portal = await getStripe().billingPortal.sessions.create(params);
  return send(res, 200, { url: portal.url });
}, { post: true, needPayments: true });
