const api = require('path');
const { toNamespacedPath: _makeLong } = require('node:path');
const { toNamespacedPath: local } = require('path');

api.toNamespacedPath(file);
_makeLong(file);
local(file);
const reference = api.toNamespacedPath;
api['_makeLong'](file); // manual
