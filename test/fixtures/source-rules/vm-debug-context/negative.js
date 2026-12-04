const api = require('./vm');
api.runInDebugContext('Debug');
const real = require('vm');
real.runInThisContext('1');
