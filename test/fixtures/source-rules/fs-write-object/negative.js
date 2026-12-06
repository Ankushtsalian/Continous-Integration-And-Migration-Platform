const fs = require('fs');
fs.writeFileSync(file, 'text');
fs.writeFileSync(file, `line ${n}`);
const report = 'done';
fs.appendFileSync(file, report);
