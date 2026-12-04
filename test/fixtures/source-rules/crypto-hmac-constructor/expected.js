const api = require('crypto');
api.createHmac('sha256', key);
api.createHmac('sha256', key).update(x);
const { Hmac } = api;
new Hmac('sha256', key); // manual
