const api = require('crypto');
api.createHash('sha256', key);
api.createHash('sha256', key).update(x);
const { Hash } = api;
new Hash('sha256', key); // manual
