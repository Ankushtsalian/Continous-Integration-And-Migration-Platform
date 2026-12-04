const api = require('child_process');
api.spawn('a', { shell: '' });
api.spawnSync('a', [], { cwd, shell: '' });
api.exec('a', { shell: '' }); // manual
