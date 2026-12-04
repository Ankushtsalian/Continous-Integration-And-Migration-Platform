const util = require('util');

if (typeof value === 'symbol') {
  run();
}
const result = !(typeof value === 'symbol');
items.filter(util.isSymbol); // manual
util.isSymbol(value, 2); // manual
