const api = require('./crypto');
api.getDiffieHellman('modp5');
const real = require('crypto');
real.getDiffieHellman('modp14');
