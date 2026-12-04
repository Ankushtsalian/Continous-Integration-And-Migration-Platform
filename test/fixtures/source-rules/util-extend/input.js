const { _extend } = require('util');
const extend = require('util')._extend; // manual
const util = require('util');

const merged = _extend({}, options);
util._extend(target, /* defaults */ defaults);
util._extend(target); // manual
