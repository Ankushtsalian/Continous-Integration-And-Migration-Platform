if (require.main === module) start();
if (require.main === module) start();
const main = require.main === module && ready;
const loaded = !(require.main === module);
module.exports = {}; module.parent; // manual
