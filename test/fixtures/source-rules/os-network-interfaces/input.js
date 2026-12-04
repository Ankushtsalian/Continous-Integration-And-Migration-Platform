const api = require('os');
const { getNetworkInterfaces } = require('node:os');
const { getNetworkInterfaces: local } = require('os');

api.getNetworkInterfaces();
getNetworkInterfaces();
local();
const reference = api.getNetworkInterfaces;
api['getNetworkInterfaces'](); // manual
