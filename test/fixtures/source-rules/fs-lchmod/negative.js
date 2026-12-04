const api = require('./fs');
api.lchmod(file, mode, done);
api.promises.lchmod(file, mode);
const real = require('fs');
real.chmod(file, mode, done);
