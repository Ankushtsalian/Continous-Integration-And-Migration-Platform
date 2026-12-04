const api = require('./assert');
new api.CallTracker();
const real = require('assert');
real.ok(true);
