const api = require('./crypto');
new api.Hmac('sha256', key);
const real = require('crypto');
real.createHmac('sha256', key);
