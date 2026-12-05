const fs = require('fs');
fs.unlink(file, done);
fs.mkdir(folder, done);
fs.writeFile(file, text, done);
fs.unlinkSync(file);
fs.promises.unlink(file);
fs.unlink(...values);
require('./fs').unlink(file);
