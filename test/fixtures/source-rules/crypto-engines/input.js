const crypto = require('crypto');
const tls = require('tls');
crypto.setEngine('pkcs11'); // manual
tls.createSecureContext({ privateKeyEngine: 'pkcs11' }); // manual
