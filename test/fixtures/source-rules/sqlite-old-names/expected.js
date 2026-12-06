const api = require('node:sqlite');
const { Database: DatabaseSync } = require('node:sqlite');
new api.Database(file);
new DatabaseSync(file);
api.Statement.prototype;
