// Keeps comments, spacing and nested calls.
const util = require('util');
const { inspect } = require('node:util');
const helpers = Array.isArray;

if (Array.isArray( list /* the list */ )) run();
const flags = lists.map(Array.isArray);
const nested = Array.isArray(
  make(Array.isArray(list)),
);
if (Array.isArray(list) || lists.every(Array.isArray)) {
  inspect(list);
}
util?.isArray(list); // manual
Array.isArray(list);
util.isArray(...lists); // manual
util.isArray = () => true; // manual
function local(Array) {
  return util.isArray(list); // manual
}
