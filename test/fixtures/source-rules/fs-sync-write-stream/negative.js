const api = require('./fs');
new api.SyncWriteStream(1);
const real = require('fs');
real.createWriteStream(file);
