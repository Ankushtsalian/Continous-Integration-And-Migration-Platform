const util = require('./util');
const lodash = require('lodash');

util.isPrimitive(value);
lodash.isPrimitive(value);
function check(util) {
  return util.isPrimitive(value);
}
class Guard {
  isPrimitive(value) {
    return this.isPrimitive(value);
  }
}
// util.isPrimitive(value) in a comment, and 'util.isPrimitive(value)' in a string
