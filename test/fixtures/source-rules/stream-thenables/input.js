const { Writable } = require('stream');
const stream = require('stream');
new Writable({ write }); // possible
class Upper extends stream.Transform {} // possible
