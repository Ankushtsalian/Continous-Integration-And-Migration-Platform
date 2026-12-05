const tls = require('tls');
tls.createServer({ ecdhCurve: 'auto' });
