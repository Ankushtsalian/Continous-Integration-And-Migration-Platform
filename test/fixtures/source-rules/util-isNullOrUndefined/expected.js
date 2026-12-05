const util = require('util');

if (value === null || value === undefined) {
  run();
}
const result = !(value === null || value === undefined);
items.filter(util.isNullOrUndefined); // manual
util.isNullOrUndefined(value, 2); // manual
