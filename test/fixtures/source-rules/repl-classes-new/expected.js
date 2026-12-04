const api = require('repl');
const { REPLServer } = require('repl');

const first = new api.REPLServer(options);
const second = new REPLServer(options).on('error', fail);
require('repl').REPLServer(options); // manual
api?.REPLServer(options); // manual
