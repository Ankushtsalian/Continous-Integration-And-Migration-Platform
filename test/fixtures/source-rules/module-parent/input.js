if (!module.parent) start();
if (module.parent === null) start();
const main = !module.parent && ready;
const loaded = !!module.parent;
module.exports = {}; module.parent; // manual
