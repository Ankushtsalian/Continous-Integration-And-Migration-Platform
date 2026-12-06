const fs = require('fs');
const { constants: { R_OK }, access } = require('fs');

fs.accessSync(file, fs.constants.F_OK | fs.constants.W_OK);
access(file, R_OK, done);
fs.stat(file, fs.constants.X_OK);
fs['X_OK']; // manual
