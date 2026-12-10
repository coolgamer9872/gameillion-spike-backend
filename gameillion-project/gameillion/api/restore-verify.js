'use strict';
// POST /api/restore-verify {email, code} — proves control of the mailbox, then signs this device in.
const { endpoint, send, readJson, clientIp, setCookie, HttpError } = require('./_lib/http');
const { getRedis, allow } = require('./_lib/redis');
const { normalizeEmail, validEmail, emailHash, hmac, safeEqual } = require('./_lib/crypto');
const { createSession, getEntitlement, publicEntitlement, SESSION_TTL } = require('./_lib/subs');

module.exports = endpoint(async (req, res, ps) => {
  const body = await readJson(req);
  const email = normalizeEmail(body.email), code = String(body.code || '').trim();
  if (!validEmail(email) || !/^\d{6}$/.test(code)) throw new HttpError(400, 'invalid_code');
  if (!(await allow('rv-ip', clientIp(req), 30, 3600))) throw new HttpError(429, 'rate_limited');

  const eh = emailHash(email), r = getRedis(), key = 'rc:' + eh;
  const rec = await r.get(key);
  if (!rec) throw new HttpError(400, 'invalid_code');
  if (rec.n >= 5) { await r.del(key); throw new HttpError(400, 'invalid_code'); }
  if (!safeEqual(rec.h, hmac('code:' + eh + ':' + code))) {
    await r.set(key, { h: rec.h, n: rec.n + 1 }, { keepTtl: true });
    throw new HttpError(400, 'invalid_code');
  }
  await r.del(key); // single use
  if (!(await r.scard('email:' + eh))) throw new HttpError(400, 'invalid_code');

  const token = await createSession(eh);
  setCookie(req, res, 'gm_sid', token, SESSION_TTL);
  const ent = await getEntitlement(eh, { force: true });
  return send(res, 200, { ok: true, ...publicEntitlement(ps, ent, true) });
}, { post: true, needPayments: true });
