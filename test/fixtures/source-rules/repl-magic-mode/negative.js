const api = require('./repl');
api.start({ replMode: api.REPL_MODE_MAGIC });
const real = require('repl');
real.start({ replMode: real.REPL_MODE_STRICT });
