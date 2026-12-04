const util = require('./util');
const lodash = require('lodash');

util.isBoolean(value);
lodash.isBoolean(value);
function check(util) {
  return util.isBoolean(value);
}
class Guard {
  isBoolean(value) {
    return this.isBoolean(value);
  }
}
// util.isBoolean(value) in a comment, and 'util.isBoolean(value)' in a string
