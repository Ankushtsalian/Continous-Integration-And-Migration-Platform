const api = require('./crypto');
if (api.fips) run();
const real = require('crypto');
real.getFips();
