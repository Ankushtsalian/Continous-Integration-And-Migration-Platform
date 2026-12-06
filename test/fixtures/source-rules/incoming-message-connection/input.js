const http = require('http');
http.createServer((req, res) => {
  res.end(req.connection.remoteAddress); // possible
});
