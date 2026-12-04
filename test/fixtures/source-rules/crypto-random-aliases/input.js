const api = require('crypto');
const { pseudoRandomBytes } = require('node:crypto');
const { pseudoRandomBytes: local } = require('crypto');

api.pseudoRandomBytes(16);
pseudoRandomBytes(16);
local(16);
const reference = api.pseudoRandomBytes;
api['pseudoRandomBytes'](16); // manual
