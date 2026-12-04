const api = require('fs');
api.access(file, (accessError) => done(!accessError));
api.access(file, (accessError) => ((found) => {
  if (found) go();
})(!accessError));
api.access(file, (accessError) => (function (found) { use(found); })(!accessError));
api.exists(file, makeCallback()); // manual
const check = promisify(api.exists); // manual
