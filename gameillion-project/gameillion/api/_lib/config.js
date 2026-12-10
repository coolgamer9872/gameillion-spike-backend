'use strict';
// Central configuration + the "payments allowed?" gate.
const env = (k, d = '') => String(process.env[k] ?? d).trim();

function stripeMode() {
  const k = env('STRIPE_SECRET_KEY');
  if (/^(sk|rk)_live_/.test(k)) return 'live';
  if (/^(sk|rk)_test_/.test(k)) return 'test';
  return null;
}

// Payments are only "on" when EVERYTHING needed is configured and the operator opted in.
// A live key is additionally ignored unless ALLOW_LIVE_PAYMENTS=true.
function paymentsStatus() {
  if (env('PAYMENTS_ENABLED') !== 'true') return { enabled: false, reason: 'disabled' };
  const mode = stripeMode();
  if (!mode) return { enabled: false, reason: 'no_stripe_key' };
  if (mode === 'live' && env('ALLOW_LIVE_PAYMENTS') !== 'true') return { enabled: false, reason: 'live_locked', mode };
  for (const k of ['STRIPE_PRICE_ID', 'STRIPE_WEBHOOK_SECRET']) {
    if (!env(k)) return { enabled: false, reason: 'missing_' + k, mode };
  }
  if (env('SESSION_SECRET').length < 32) return { enabled: false, reason: 'weak_session_secret', mode };
  return { enabled: true, mode };
}

function siteUrl(req) {
  const fixed = env('SITE_URL').replace(/\/+$/, '');
  if (fixed) return fixed;
  const host = (req && req.headers && req.headers.host) || 'localhost:3000';
  const local = /^(localhost|127\.0\.0\.1)(:|$)/.test(host);
  return (local ? 'http://' : 'https://') + host;
}

module.exports = { env, stripeMode, paymentsStatus, siteUrl };
