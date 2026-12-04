const api = require('crypto');
const { pbkdf2Sync } = api;
api.pbkdf2(password, salt, 1000, 64, 'sha1', done);
api.pbkdf2Sync(password, salt, 1000, 64, 'sha1');
pbkdf2Sync(password, salt, 1000, 64, 'sha1');
