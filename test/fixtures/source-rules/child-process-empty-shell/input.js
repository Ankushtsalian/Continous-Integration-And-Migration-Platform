const api = require('child_process');
api.exec('git', { shell: '' }); // manual
api.spawn('git', [], { shell: '' }); // manual
