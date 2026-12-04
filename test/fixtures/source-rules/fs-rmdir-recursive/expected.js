const fs = require('fs');
const fsp = require('fs').promises;
const { rmdir, rmdirSync } = require('fs');
const promises = require('node:fs/promises');

fs.rm(dir, { recursive: true, force: true }, done);
fs.rmSync(dir, { recursive: true, maxRetries: 3, force: true });
fs.rmSync(dir, {
  recursive: true,
  force: true,
});
await fsp.rm(dir, { recursive: true, force: true });
await fs.promises.rm(dir, { recursive, force: true });
await promises.rm(dir, { recursive: true, force: false });
rmdir(dir, { recursive: true }, done); // manual
rmdirSync(dir, options); // possible
fs.rmdir(dir, options, done); // possible
fs.rmdirSync(dir, { ...options, recursive: true }); // manual
