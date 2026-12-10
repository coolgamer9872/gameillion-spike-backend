const h = require('./_h');
module.exports = (req, res) => {
  h.base(res);
  if (req.method !== 'POST') return res.status(405).end(JSON.stringify({ error: 'POST only' }));
  res.status(200).end(JSON.stringify({ ok: true, body: req.body === undefined ? null : req.body, seen: h.seen(req) }));
};
