const api = require('async_hooks');
const { executionAsyncId: currentId } = require('node:async_hooks');
const { executionAsyncId: local } = require('async_hooks');

api.executionAsyncId();
currentId();
local();
const reference = api.executionAsyncId;
api['currentId'](); // manual
