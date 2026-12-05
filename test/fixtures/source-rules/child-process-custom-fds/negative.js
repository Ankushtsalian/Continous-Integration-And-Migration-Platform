const { spawn } = require('child_process');
spawn('ls', [], { stdio: [0, 1, 2] });
