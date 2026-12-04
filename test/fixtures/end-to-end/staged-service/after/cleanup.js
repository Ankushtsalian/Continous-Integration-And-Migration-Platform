const fs = require('fs');
const util = require('util');

exports.clean = (folder) => fs.rmdirSync(folder, { recursive: true });
exports.isDate = (value) => util.types.isDate(value);
