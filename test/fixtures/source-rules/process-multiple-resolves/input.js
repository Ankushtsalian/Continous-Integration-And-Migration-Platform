start();
process.on('multipleResolves', (type) => {
  log(type);
});
if (debug) process.on('multipleResolves', log); // manual
