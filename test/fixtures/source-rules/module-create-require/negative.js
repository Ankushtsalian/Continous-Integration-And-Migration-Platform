const api = require('./module');
const createRequireFromPath = () => undefined;

api.createRequireFromPath(__filename);
createRequireFromPath(__filename);
require('module').createRequire(__filename);
