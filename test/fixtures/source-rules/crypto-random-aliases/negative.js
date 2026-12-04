const api = require('./crypto');
const pseudoRandomBytes = () => undefined;

api.pseudoRandomBytes(16);
pseudoRandomBytes(16);
require('crypto').randomBytes(16);
