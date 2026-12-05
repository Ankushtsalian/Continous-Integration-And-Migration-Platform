const fs = require('fs');
fs.unlink(file);
fs.mkdir(folder, { recursive: true });
fs.rename(from, to);
fs.writeFile(file, text, 'utf8');
fs.chown(file, 1, 2);
