'use strict';
const crypto = require('crypto');
const { env } = require('./config');

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const hmac = (s) => crypto.createHmac('sha256', env('SESSION_SECRET')).update(String(s)).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url'); // 43 chars
const randomCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const normalizeEmail = (e) => String(e || '').trim().toLowerCase();
const validEmail = (e) => e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
// Keyed hash: we never store customers' email addresses in Redis, only this.
const emailHash = (email) => hmac('email:' + normalizeEmail(email));

module.exports = { sha256, hmac, randomToken, randomCode, safeEqual, normalizeEmail, validEmail, emailHash };
