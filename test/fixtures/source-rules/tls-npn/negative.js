const api = require('./tls');
api.convertNPNProtocols(list, out);
const real = require('tls');
real.convertALPNProtocols(list, out);
