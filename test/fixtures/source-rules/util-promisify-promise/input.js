const util = require('util');
const fs = require('fs');
util.promisify(work); // possible
util.promisify(fs.promises.readFile); // possible
