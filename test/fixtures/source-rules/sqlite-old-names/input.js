const api = require('node:sqlite');
const { DatabaseSync } = require('node:sqlite');
new api.DatabaseSync(file);
new DatabaseSync(file);
api.StatementSync.prototype;
