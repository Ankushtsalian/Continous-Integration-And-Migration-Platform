const vm = require('vm');
new vm.Script(code, { cachedData }).createCachedData();
