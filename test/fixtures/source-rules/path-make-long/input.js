const api = require('path');
const { _makeLong } = require('node:path');
const { _makeLong: local } = require('path');

api._makeLong(file);
_makeLong(file);
local(file);
const reference = api._makeLong;
api['_makeLong'](file); // manual
