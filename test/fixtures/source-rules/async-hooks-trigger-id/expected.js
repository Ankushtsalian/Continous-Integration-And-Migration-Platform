const api = require('async_hooks');
const { triggerAsyncId: triggerId } = require('node:async_hooks');
const { triggerAsyncId: local } = require('async_hooks');

api.triggerAsyncId();
triggerId();
local();
const reference = api.triggerAsyncId;
api['triggerId'](); // manual
