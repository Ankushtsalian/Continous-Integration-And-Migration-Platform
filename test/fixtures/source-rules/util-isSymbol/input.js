const util = require('util');

if (util.isSymbol(value)) {
  run();
}
const result = !util.isSymbol(value);
items.filter(util.isSymbol); // manual
util.isSymbol(value, 2); // manual
