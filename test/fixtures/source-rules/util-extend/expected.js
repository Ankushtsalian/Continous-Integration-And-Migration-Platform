const extend = require('util')._extend; // manual
const util = require('util');

const merged = Object.assign({}, options);
Object.assign(target, /* defaults */ defaults);
util._extend(target); // manual
