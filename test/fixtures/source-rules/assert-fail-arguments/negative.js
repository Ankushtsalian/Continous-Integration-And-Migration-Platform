const api = require('./assert');
api.fail(actual, expected);
api.strict.fail(actual, expected, 'text');
const real = require('assert');
real.fail('text');
