const h = require('./_h');
module.exports = (req, res) => {
  h.base(res);
  if (req.method !== 'POST') return res.status(405).end(JSON.stringify({ error: 'POST only' }));
  const value = h.nonce();
  // Same attributes planned for the real session cookie: __Host- prefix, Secure, HttpOnly, Path=/, no Domain.
  res.setHeader('Set-Cookie', `__Host-spike=${value}; Max-Age=86400; Path=/; Secure; HttpOnly; SameSite=Lax`);
  res.status(200).end(JSON.stringify({ ok: true, cookieValueSet: value, seen: h.seen(req) }));
};
