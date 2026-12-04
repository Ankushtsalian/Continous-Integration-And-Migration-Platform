const fs = require('fs');
const extra = require('fs-extra');

fs.rmdir(dir, done);
fs.rmdir(dir, () => {});
fs.rmdirSync(dir);
fs.rmdirSync(dir, { recursive: false });
fs.rmdirSync(dir, { maxRetries: 2 });
extra.rmdir(dir, { recursive: true });
fs.rm(dir, { recursive: true }, done);
