const util = require('util');

if (util.isBoolean(value)) {
  run();
}
const result = !util.isBoolean(value);
items.filter(util.isBoolean); // manual
util.isBoolean(value, 2); // manual
