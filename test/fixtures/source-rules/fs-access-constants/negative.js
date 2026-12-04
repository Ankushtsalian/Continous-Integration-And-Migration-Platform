const fs = require('fs');
const R_OK = 4;
fs.accessSync(file, fs.constants.F_OK | R_OK);
