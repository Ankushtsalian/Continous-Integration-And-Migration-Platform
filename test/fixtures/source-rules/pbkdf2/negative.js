const crypto = require('crypto');
crypto.scryptSync(password, salt, 64);
