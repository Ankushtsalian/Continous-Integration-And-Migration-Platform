const api = require('repl');
const { REPLServer } = require('repl');

const first = api.REPLServer(options);
const second = REPLServer(options).on('error', fail);
require('repl').REPLServer(options); // manual
api?.REPLServer(options); // manual
