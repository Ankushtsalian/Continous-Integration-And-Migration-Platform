'use strict';

/** Old callers pass the number as text. */
function normalize(invoice) {
  if (invoice.number === null || invoice.number === undefined) {
    throw new TypeError('An invoice needs a number');
  }
  return {
    number: typeof invoice.number === 'string' ? invoice.number : String(invoice.number),
    lines: Array.isArray(invoice.lines) ? invoice.lines : [invoice.lines],
  };
}

function encode(invoice) {
  return new Buffer(JSON.stringify(normalize(invoice)), 'utf8').toString('base64');
}

module.exports = { encode, normalize };
