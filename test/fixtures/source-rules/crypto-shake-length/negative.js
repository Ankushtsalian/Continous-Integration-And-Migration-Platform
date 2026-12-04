const api = require('./crypto');
api.createHash('shake128');
const real = require('crypto');
real.createHash('shake128', { outputLength: 16 });
real.createHash('sha256');
