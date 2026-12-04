const api = require('async_hooks');
const { triggerId } = require('node:async_hooks');
const { triggerId: local } = require('async_hooks');

api.triggerId();
triggerId();
local();
const reference = api.triggerId;
api['triggerId'](); // manual
