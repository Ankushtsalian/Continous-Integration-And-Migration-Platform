const util = require('util');

const plain = Object(value) !== value;
util.isPrimitive(next()); // manual
function shadow(Object) {
  return util.isPrimitive(value); // manual
}
