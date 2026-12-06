const diagnostics = require('node:diagnostics_channel'); // possible
diagnostics.channel('app').subscribe(onMessage);
