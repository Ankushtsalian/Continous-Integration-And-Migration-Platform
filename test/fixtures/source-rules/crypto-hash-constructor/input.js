const api = require('crypto');
new api.Hash('sha256', key);
api.Hash('sha256', key).update(x);
const { Hash } = api;
new Hash('sha256', key); // manual
