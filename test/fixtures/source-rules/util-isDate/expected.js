const util = require('util');
const { types: { isDate }, format } = require('util');
const { types: { isDate: check } } = require('util');

util.types.isDate(value) && isDate(value) && check(value);
list.filter(util.types.isDate);
util?.types.isDate(value);
util['isDate'](value); // manual
