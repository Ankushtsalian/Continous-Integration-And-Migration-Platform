const util = require('util');

// Old checks that newer Node.js versions removed.
exports.isFlag = (value) => util.isBoolean(value);
exports.isEmpty = (value) => util.isNullOrUndefined(value);
