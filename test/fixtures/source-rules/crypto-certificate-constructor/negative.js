const api = require('./crypto');
new api.Certificate();
const real = require('crypto');
real.Certificate.verifySpkac(spkac);
