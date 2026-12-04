const api = require('fs');
api.exists(file, done);
api.exists(file, (found) => {
  if (found) go();
});
api.exists(file, function (found) { use(found); });
api.exists(file, makeCallback()); // manual
const check = promisify(api.exists); // manual
