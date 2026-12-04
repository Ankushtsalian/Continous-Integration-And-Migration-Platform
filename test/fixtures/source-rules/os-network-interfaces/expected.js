const api = require('os');
const { networkInterfaces: getNetworkInterfaces } = require('node:os');
const { networkInterfaces: local } = require('os');

api.networkInterfaces();
getNetworkInterfaces();
local();
const reference = api.networkInterfaces;
api['getNetworkInterfaces'](); // manual
