const api = require('./async_hooks');
const currentId = () => undefined;

api.currentId();
currentId();
require('async_hooks').executionAsyncId();
