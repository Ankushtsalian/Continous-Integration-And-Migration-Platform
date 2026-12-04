const util = require('util');

if (util.isNull(value)) {
  run();
}
const result = !util.isNull(value);
items.filter(util.isNull); // manual
util.isNull(value, 2); // manual
