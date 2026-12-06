const fs = require('fs');
fs.writeFileSync(file, { toString }); // manual
fs.writeFileSync(file, value); // possible
