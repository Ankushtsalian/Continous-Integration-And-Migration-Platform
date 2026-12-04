const api = require('./module');
api.register('./hooks.mjs');
const real = require('module');
real.registerHooks({});
