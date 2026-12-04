const api = require('./crypto');
api.pbkdf2(password, salt, 1000, 64, done);
api.pbkdf2Sync(password, salt, 1000, 64);
const real = require('crypto');
real.pbkdf2(password, salt, 1000, 64, 'sha512', done);
real.pbkdf2Sync(password, salt, 1000, 64, 'sha512');
