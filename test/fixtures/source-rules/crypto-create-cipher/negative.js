const api = require('./crypto');
api.createCipher('aes-256-cbc', password);
api.createDecipher('aes-256-cbc', password);
const real = require('crypto');
real.createCipheriv('aes-256-cbc', key, iv);
