const api = require('zlib');
const { Gunzip } = require('zlib');

const first = api.Gunzip(options);
const second = Gunzip(options).on('error', fail);
require('zlib').Gunzip(options); // manual
api?.Gunzip(options); // manual
