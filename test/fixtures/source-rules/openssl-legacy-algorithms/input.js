const crypto = require('crypto');
crypto.createHash('md4').update(data); // manual
crypto.createCipheriv('des-cbc', key, iv); // manual
