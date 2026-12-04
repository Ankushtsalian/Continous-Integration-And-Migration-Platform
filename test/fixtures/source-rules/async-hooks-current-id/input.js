const api = require('async_hooks');
const { currentId } = require('node:async_hooks');
const { currentId: local } = require('async_hooks');

api.currentId();
currentId();
local();
const reference = api.currentId;
api['currentId'](); // manual
