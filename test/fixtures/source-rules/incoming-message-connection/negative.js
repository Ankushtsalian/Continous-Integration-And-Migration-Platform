const http = require('http');
const mongoose = require('mongoose');
http.createServer((req, res) => {
  res.end(req.socket.remoteAddress);
});
mongoose.connection.close();
