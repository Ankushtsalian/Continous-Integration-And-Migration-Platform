const util = require('util');

if (typeof value === 'boolean') {
  run();
}
const result = !(typeof value === 'boolean');
items.filter(util.isBoolean); // manual
util.isBoolean(value, 2); // manual
