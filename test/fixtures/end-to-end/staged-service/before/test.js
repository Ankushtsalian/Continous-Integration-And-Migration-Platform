const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { clean, isDate } = require('./cleanup');

assert.strictEqual(isDate(new Date()), true);
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-job-'));
fs.writeFileSync(path.join(folder, 'file'), '');
clean(folder);
assert.strictEqual(fs.existsSync(folder), false);
