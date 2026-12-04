const url = require('url');
function handle(req) {
  const parsed = new URL('http://localhost' + req.url);
  send(parsed.pathname, Object.fromEntries(parsed.searchParams).id, (parsed.pathname + parsed.search));
  return new URL('http://localhost' + req.url).pathname;
}
const host = new URL(address).hostname;
const all = Object.fromEntries(new URL(address).searchParams);
const text = new URL('https://example.com/a?b=1').search.slice(1);
send(url.parse(address)); // manual
const auth = url.parse(address).auth; // manual
const relative = url.parse('/a').pathname; // manual
const { pathname } = url.parse(address); // manual
