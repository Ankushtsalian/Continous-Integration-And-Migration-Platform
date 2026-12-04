const api = require('./async_hooks');
api.runInAsyncIdScope(1, run);
const real = require('async_hooks');
real.executionAsyncId();
