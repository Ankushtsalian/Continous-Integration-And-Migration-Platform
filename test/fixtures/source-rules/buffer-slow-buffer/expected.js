const { Buffer } = require('buffer');
const buffer = require('buffer');

const slow = Buffer.allocUnsafeSlow(64);
const other = Buffer.allocUnsafeSlow(32);
Buffer.allocUnsafeSlow(1);
class Pool extends buffer.SlowBuffer {} // manual
