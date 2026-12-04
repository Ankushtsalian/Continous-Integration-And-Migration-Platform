const fs = require('fs');
const { R_OK, access } = require('fs');

fs.accessSync(file, fs.F_OK | fs.W_OK);
access(file, R_OK, done);
fs['X_OK']; // manual
