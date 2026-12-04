const api = require('child_process');
api.spawn('a', { shell: false });
api.spawnSync('a', [], { cwd, shell: false });
api.exec('a', { shell: '' }); // manual
