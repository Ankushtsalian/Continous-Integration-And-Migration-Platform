'use strict';

const util = require('util');
const { isString, isNullOrUndefined } = require('util');

/** Old callers pass the number as text. */
function normalize(invoice) {
  if (isNullOrUndefined(invoice.number)) {
    throw new TypeError('An invoice needs a number');
  }
  return {
    number: isString(invoice.number) ? invoice.number : String(invoice.number),
    lines: util.isArray(invoice.lines) ? invoice.lines : [invoice.lines],
  };
}

function encode(invoice) {
  return new Buffer(JSON.stringify(normalize(invoice)), 'utf8').toString('base64');
}

module.exports = { encode, normalize };
