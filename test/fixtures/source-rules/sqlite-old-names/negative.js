const api = require('./node:sqlite');
new api.DatabaseSync(file);
const real = require('node:sqlite');
new real.Database(file);
