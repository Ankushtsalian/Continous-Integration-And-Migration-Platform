const api = require('crypto');
const { randomBytes: pseudoRandomBytes } = require('node:crypto');
const { randomBytes: local } = require('crypto');

api.randomBytes(16);
pseudoRandomBytes(16);
local(16);
const reference = api.randomBytes;
api['pseudoRandomBytes'](16); // manual
