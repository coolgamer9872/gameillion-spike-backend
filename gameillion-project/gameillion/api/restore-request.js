'use strict';
// POST /api/restore-request {email} — emails a 6-digit one-time code IF that email has a Gameillion
// subscription record. The answer is always the same, so this can't be used to discover who subscribes.
const { endpoint, send, readJson, clientIp, HttpError } = require('./_lib/http');
const { getRedis, allow } = require('./_lib/redis');
const { normalizeEmail, validEmail, emailHash, randomCode, hmac } = require('./_lib/crypto');
const { sendRestoreCode } = require('./_lib/mail');

module.exports = endpoint(async (req, res) => {
  const { email: raw } = await readJson(req);
  const email = normalizeEmail(raw);
  if (!validEmail(email)) throw new HttpError(400, 'bad_email');
  if (!(await allow('rr-ip', clientIp(req), 8, 3600))) throw new HttpError(429, 'rate_limited');

  const generic = { ok: true };
  const eh = emailHash(email), r = getRedis();
  if (!(await allow('rr-email', eh, 5, 3600))) return send(res, 200, generic);      // hourly cap per email
  if (!(await allow('rr-cool', eh, 1, 45))) return send(res, 200, generic);          // 45 s cooldown

  const known = await r.scard('email:' + eh);
  if (known > 0) {
    const code = randomCode();
    await r.set('rc:' + eh, { h: hmac('code:' + eh + ':' + code), n: 0 }, { ex: 600 });
    try { await sendRestoreCode(email, code); }
    catch (e) { console.error('[mail]', e && e.message); } // still answer generically
  }
  return send(res, 200, generic);
}, { post: true, needPayments: true });
