const diagnostics = require('./diagnostics_channel');
diagnostics.channel('app').subscribe(onMessage);
