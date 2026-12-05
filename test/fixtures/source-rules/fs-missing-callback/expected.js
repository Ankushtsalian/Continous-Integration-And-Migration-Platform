const fs = require('fs');
fs.unlink(file, (error) => { if (error) throw error; });
fs.mkdir(folder, { recursive: true }, (error) => { if (error) throw error; });
fs.rename(from, to, (error) => { if (error) throw error; });
fs.writeFile(file, text, 'utf8', (error) => { if (error) throw error; });
fs.chown(file, 1, 2, (error) => { if (error) throw error; });
