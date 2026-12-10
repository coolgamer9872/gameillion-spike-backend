'use strict';
const Stripe = require('stripe');
const { env } = require('./config');

let client;
function getStripe() {
  if (globalThis.__GM_STRIPE__) return globalThis.__GM_STRIPE__; // test hook only
  if (!client) {
    const key = env('STRIPE_SECRET_KEY');
    if (!key) throw new Error('Stripe is not configured');
    client = new Stripe(key, { maxNetworkRetries: 2, appInfo: { name: 'gameillion' } });
  }
  return client;
}

module.exports = { getStripe };
