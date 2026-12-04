const util = require('util');
const { types: { isRegExp }, format } = require('util');
const { types: { isRegExp: check } } = require('util');

util.types.isRegExp(value) && isRegExp(value) && check(value);
list.filter(util.types.isRegExp);
util?.types.isRegExp(value);
util['isRegExp'](value); // manual
