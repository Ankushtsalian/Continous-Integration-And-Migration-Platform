const api = require('./child_process');
api.exec('git', { shell: '' });
api.spawn('git', [], { shell: '' });
const real = require('child_process');
real.exec('git', { shell: '/bin/bash' });
