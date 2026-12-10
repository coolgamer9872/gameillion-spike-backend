const h = require('./_h');
module.exports = (req, res) => {
  h.base(res);
  res.status(200).end(JSON.stringify({
    ok: true,
    cookieValueSeen: h.cookies(req)['__Host-spike'] || null,
    nonce: h.nonce(),          // changes every call; a repeat means a cache served it
    time: new Date().toISOString(),
    seen: h.seen(req),
  }));
};
