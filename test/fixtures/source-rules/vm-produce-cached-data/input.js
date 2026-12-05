const vm = require('vm');
new vm.Script(code, { produceCachedData: true }); // manual
