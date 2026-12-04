const api = require('./async_hooks');
const triggerId = () => undefined;

api.triggerId();
triggerId();
require('async_hooks').triggerAsyncId();
