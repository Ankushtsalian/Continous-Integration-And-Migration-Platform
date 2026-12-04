const util = require('util');

if (util.isNumber(value)) {
  run();
}
const result = !util.isNumber(value);
items.filter(util.isNumber); // manual
util.isNumber(value, 2); // manual
