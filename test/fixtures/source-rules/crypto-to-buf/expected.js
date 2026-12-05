const api = require('crypto');
legacyToBuf(text);

function legacyToBuf(value, encoding) {
  if (typeof value !== 'string') {
    return value;
  }
  return Buffer.from(value, encoding === 'buffer' ? 'utf8' : encoding);
}
