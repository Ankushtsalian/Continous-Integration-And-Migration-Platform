const api = require('crypto');
api.pbkdf2(password, salt, 1000, 64, done); // manual
api.pbkdf2Sync(password, salt, 1000, 64); // manual
