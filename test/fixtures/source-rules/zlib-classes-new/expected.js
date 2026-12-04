const api = require('zlib');
const { Gunzip } = require('zlib');

const first = new api.Gunzip(options);
const second = new Gunzip(options).on('error', fail);
require('zlib').Gunzip(options); // manual
api?.Gunzip(options); // manual
