const url = require('url');
function handle(req) {
  const parsed = url.parse(req.url, true);
  send(parsed.pathname, parsed.query.id, parsed.path);
  return url.parse(req.url).pathname;
}
const host = url.parse(address).hostname;
const all = url.parse(address, true).query;
const text = url.parse('https://example.com/a?b=1').query;
send(url.parse(address)); // manual
const auth = url.parse(address).auth; // manual
const relative = url.parse('/a').pathname; // manual
const { pathname } = url.parse(address); // manual
