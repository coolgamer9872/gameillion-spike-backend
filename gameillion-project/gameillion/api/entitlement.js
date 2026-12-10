'use strict';
// GET /api/entitlement  — "what does this browser get?" Answered from the server-side record,
// never from anything the browser claims. ?refresh=1 re-verifies with Stripe (rate-limited).
const { endpoint, send, parseCookies, setCookie, clearCookie } = require('./_lib/http');
const { getSession, getEntitlement, publicEntitlement, SESSION_TTL } = require('./_lib/subs');
const { allow } = require('./_lib/redis');
const { sha256 } = require('./_lib/crypto');

module.exports = endpoint(async (req, res, ps) => {
  if (!ps.enabled) return send(res, 200, { enabled: false });
  const signedOut = { enabled: true, mode: ps.mode, signedIn: false, access: false, state: 'none', until: 0, cancelling: false, hasCustomer: false };
  const token = parseCookies(req).gm_sid;
  if (!token) return send(res, 200, signedOut);
  const sess = await getSession(token);
  if (!sess) { clearCookie(req, res, 'gm_sid'); return send(res, 200, signedOut); }
  const wantsRefresh = /(^|[?&])refresh=1(&|$)/.test(req.url || '');
  const force = wantsRefresh && (await allow('refresh', sha256(token), 1, 10));
  const ent = await getEntitlement(sess.eh, { force });
  setCookie(req, res, 'gm_sid', token, SESSION_TTL); // sliding cookie lifetime
  return send(res, 200, publicEntitlement(ps, ent, true));
});
