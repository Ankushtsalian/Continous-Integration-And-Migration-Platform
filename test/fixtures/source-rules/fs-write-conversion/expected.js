const fs = require('fs');
const { writeFileSync } = fs;
fs.writeFileSync('count', String(42));
fs.writeFile('list', String([1, 2]), done);
writeFileSync('count', String(42));
