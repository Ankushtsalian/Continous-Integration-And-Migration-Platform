const api = require('module');
const { createRequireFromPath } = require('node:module');
const { createRequireFromPath: local } = require('module');

api.createRequireFromPath(__filename);
createRequireFromPath(__filename);
local(__filename);
const reference = api.createRequireFromPath;
api['createRequireFromPath'](__filename); // manual
