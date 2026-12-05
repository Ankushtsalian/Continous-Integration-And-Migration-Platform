const { spawn } = require('child_process');
spawn('ls', [], { customFds: [0, 1, 2] }); // manual
spawn('ls', { customFds: [0, 1, 2] }); // manual
