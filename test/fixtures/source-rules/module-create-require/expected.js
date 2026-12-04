const api = require('module');
const { createRequire: createRequireFromPath } = require('node:module');
const { createRequire: local } = require('module');

api.createRequire(__filename);
createRequireFromPath(__filename);
local(__filename);
const reference = api.createRequire;
api['createRequireFromPath'](__filename); // manual
