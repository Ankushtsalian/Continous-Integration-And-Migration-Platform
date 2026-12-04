const fs = require('fs');
const { writeFileSync } = fs;
fs.writeFileSync('count', 42);
fs.writeFile('list', [1, 2], done);
writeFileSync('count', 42);
