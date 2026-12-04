const fs = require('fs');
const fsp = require('fs').promises;
const { rmdir, rmdirSync } = require('fs');
const promises = require('node:fs/promises');

fs.rmdir(dir, { recursive: true }, done);
fs.rmdirSync(dir, { recursive: true, maxRetries: 3 });
fs.rmdirSync(dir, {
  recursive: true,
});
await fsp.rmdir(dir, { recursive: true });
await fs.promises.rmdir(dir, { recursive });
await promises.rmdir(dir, { recursive: true, force: false });
rmdir(dir, { recursive: true }, done); // manual
rmdirSync(dir, options); // possible
fs.rmdir(dir, options, done); // possible
fs.rmdirSync(dir, { ...options, recursive: true }); // manual
