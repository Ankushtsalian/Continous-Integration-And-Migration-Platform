const fs = require('fs');
fs.readdirSync(folder, { withFileTypes: true }); // possible
fs.opendirSync(folder); // possible
