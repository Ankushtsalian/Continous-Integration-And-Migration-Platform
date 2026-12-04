const api = require('http');
const { Agent } = require('http');

const first = new api.Agent(options);
const second = new Agent(options).on('error', fail);
require('http').Agent(options); // manual
api?.Agent(options); // manual
