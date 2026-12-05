const tls = require('tls');
tls.createServer({ ecdhCurve: false }); // manual
new tls.TLSSocket(socket, { ecdhCurve: false }); // manual
