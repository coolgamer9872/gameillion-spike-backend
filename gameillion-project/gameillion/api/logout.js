'use strict';
// POST /api/logout — signs out THIS device only (the subscription itself is untouched).
const { endpoint, send, parseCookies, clearCookie } = require('./_lib/http');
const { destroySession } = require('./_lib/subs');

module.exports = endpoint(async (req, res) => {
  const token = parseCookies(req).gm_sid;
  if (token) await destroySession(token);
  clearCookie(req, res, 'gm_sid');
  return send(res, 200, { ok: true });
}, { post: true, needPayments: true });
