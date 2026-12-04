const util = require('util');
const crypto = require('crypto');
const { promisify } = require('util');
const { readFile } = require('fs');
util.callbackify(work);
promisify(crypto.scrypt);
promisify(readFile);
