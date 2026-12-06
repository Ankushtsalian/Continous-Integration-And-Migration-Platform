process.exit({ code: 1 }); // manual
process.exit('failed'); // possible
process.exit(code); // possible
process.exitCode = { code: 1 }; // manual
process.exitCode = status; // possible
