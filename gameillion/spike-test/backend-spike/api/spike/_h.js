// Shared helpers for the throwaway spike. Not part of the real backend.
const crypto = require('crypto');
exports.base = (res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
};
exports.cookies = (req) => {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
};
exports.nonce = () => crypto.randomBytes(6).toString('hex');
exports.seen = (req) => ({
  method: req.method,
  host: req.headers.host,
  xForwardedHost: req.headers['x-forwarded-host'] || null,
  origin: req.headers.origin || null,
  referer: req.headers.referer || null,
  contentType: req.headers['content-type'] || null,
});
