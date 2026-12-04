const crypto = require('crypto');
crypto.pbkdf2Sync(password, salt, 0, 64, 'sha512'); // possible
