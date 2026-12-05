const api = require('module');
legacyModuleDebug('text');

function legacyModuleDebug(...values) {
  require('util').debuglog('module')(...values);
}
