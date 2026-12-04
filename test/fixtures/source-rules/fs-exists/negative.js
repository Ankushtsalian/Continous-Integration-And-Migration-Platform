const api = require('./fs');
api.exists(file, done);
const real = require('fs');
real.existsSync(file);
