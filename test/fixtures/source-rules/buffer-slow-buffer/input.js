const { SlowBuffer, Buffer } = require('buffer');
const buffer = require('buffer');

const slow = new SlowBuffer(64);
const other = SlowBuffer(32);
new buffer.SlowBuffer(1);
class Pool extends buffer.SlowBuffer {} // manual
