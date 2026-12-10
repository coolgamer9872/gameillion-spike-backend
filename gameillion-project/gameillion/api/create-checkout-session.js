'use strict';
// POST /api/create-checkout-session — starts Stripe Checkout (subscription mode).
// The price comes from the server environment, never from the browser.
const crypto = require('crypto');
const { endpoint, send, parseCookies, setCookie, clientIp, HttpError } = require('./_lib/http');
const { env, siteUrl } = require('./_lib/config');
const { getStripe } = require('./_lib/stripe');
const { allow } = require('./_lib/redis');
const { getSession, getEntitlement } = require('./_lib/subs');

module.exports = endpoint(async (req, res, ps) => {
  if (!(await allow('checkout', clientIp(req), 15, 3600))) throw new HttpError(429, 'rate_limited');

  // Don't let someone who already has working access pay twice.
  const token = parseCookies(req).gm_sid;
  const sess = token && (await getSession(token));
  if (sess) {
    const ent = await getEntitlement(sess.eh);
    if (ent.access) throw new HttpError(409, 'already_subscribed');
  }

  // Binds this checkout to THIS browser: the success page only works for the browser that started it.
  const nonce = crypto.randomBytes(24).toString('base64url');
  const base = siteUrl(req);
  const session = await getStripe().checkout.sessions.create({
    mode: 'subscription',
    line_items: [{ price: env('STRIPE_PRICE_ID'), quantity: 1 }],
    client_reference_id: nonce,
    success_url: `${base}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${base}/?checkout=cancel`,
    billing_address_collection: 'auto',
    metadata: { app: 'gameillion' },
    subscription_data: { metadata: { app: 'gameillion' } },
    custom_text: {
      submit: { message: 'Gameillion Unlimited is a monthly subscription. It renews automatically every month until you cancel. Cancel any time from the Unlimited page on Gameillion; you keep access until the end of the period you have paid for.' },
    },
  });
  if (!session.url) throw new Error('Stripe returned no checkout URL');
  setCookie(req, res, 'gm_co', nonce, 3600);
  return send(res, 200, { url: session.url });
}, { post: true, needPayments: true });
