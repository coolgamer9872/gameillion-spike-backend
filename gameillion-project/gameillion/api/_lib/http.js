'use strict';
const { env, paymentsStatus, siteUrl } = require('./config');

class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function parseCookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(/;\s*/).forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i)] = decodeURIComponent(p.slice(i + 1));
  });
  return out;
}

const isHttps = (req) => req.headers['x-forwarded-proto'] === 'https' || !!process.env.VERCEL;

function setCookie(req, res, name, value, maxAgeSec) {
  const c = `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}` + (isHttps(req) ? '; Secure' : '');
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, c) : [c]);
}
const clearCookie = (req, res, name) => setCookie(req, res, name, '', 0);

function clientIp(req) {
  const h = req.headers['x-vercel-forwarded-for'] || req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || '';
  return String(h).split(',')[0].trim() || (req.socket && req.socket.remoteAddress) || 'unknown';
}

// CSRF defence for cookie-authenticated POSTs: JSON content type + same-origin.
function assertSameOrigin(req) {
  if (!/^application\/json/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'bad_content_type');
  const origin = req.headers.origin;
  if (origin) {
    let o; try { o = new URL(origin); } catch { throw new HttpError(403, 'bad_origin'); }
    const ok = o.host === req.headers.host || o.origin === new URL(siteUrl(req)).origin;
    if (!ok) throw new HttpError(403, 'bad_origin');
  } else if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) {
    throw new HttpError(403, 'bad_origin');
  }
}

async function readJson(req) {
  let b = req.body;
  if (Buffer.isBuffer(b)) b = b.toString('utf8');
  if (typeof b === 'string') { try { return JSON.parse(b || '{}'); } catch { throw new HttpError(400, 'bad_json'); } }
  if (b && typeof b === 'object') return b;
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 16384) throw new HttpError(413, 'too_large'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new HttpError(400, 'bad_json'); }
}

// Wraps an endpoint: method check, JSON-in/JSON-out, no secrets in errors.
// opts.post: POST + CSRF checks.  opts.needPayments: 404-style "off" answer when payments are not enabled.
function endpoint(handler, opts = {}) {
  return async (req, res) => {
    try {
      const method = opts.post ? 'POST' : 'GET';
      if (req.method !== method) { res.setHeader('Allow', method); return send(res, 405, { error: 'method_not_allowed' }); }
      const ps = paymentsStatus();
      if (opts.needPayments && !ps.enabled) return send(res, 503, { error: 'payments_off' });
      if (opts.post) assertSameOrigin(req);
      return await handler(req, res, ps);
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.code });
      console.error('[api]', req.url, e && e.message); // message only — never log secrets/tokens
      return send(res, 500, { error: 'server_error' });
    }
  };
}

module.exports = { HttpError, send, parseCookies, setCookie, clearCookie, clientIp, readJson, assertSameOrigin, endpoint, env };
