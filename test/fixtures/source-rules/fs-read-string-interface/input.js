const fs = require('fs');
fs.read(fd, 10, 0, 'utf8', done); // manual
fs.readSync(fd, length, 0, 'utf8'); // manual
