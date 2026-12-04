const tls = require('tls');
const https = require('node:https');
tls.connect(443, host); // possible
https.get(url); // possible
