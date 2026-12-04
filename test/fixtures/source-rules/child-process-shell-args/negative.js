const api = require('./child_process');
api.spawn('git', parameters, { shell: true });
const real = require('child_process');
real.spawn('git', parameters);
real.spawn('git', parameters, { shell: false });
real.spawn('git status', { shell: true });
