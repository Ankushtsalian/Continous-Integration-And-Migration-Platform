const util = require('util');
const { isDate, format } = require('util');
const { isDate: check } = require('util');

util.isDate(value) && isDate(value) && check(value);
list.filter(util.isDate);
util?.isDate(value);
util['isDate'](value); // manual
