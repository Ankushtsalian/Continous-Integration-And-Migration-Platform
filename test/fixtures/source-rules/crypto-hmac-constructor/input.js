const api = require('crypto');
new api.Hmac('sha256', key);
api.Hmac('sha256', key).update(x);
const { Hmac } = api;
new Hmac('sha256', key); // manual
