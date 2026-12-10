const h = require('./_h');
module.exports = (req, res) => {
  // Relative Location: a correct proxy leaves the browser on the front domain.
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Location', '/?redirected=1');
  res.status(302).end();
};
