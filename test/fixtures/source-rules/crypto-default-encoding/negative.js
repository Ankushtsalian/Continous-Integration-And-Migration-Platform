const api = require('./crypto');
api.DEFAULT_ENCODING = 'hex';
const real = require('crypto');
real.createHash('sha256');
