process.exit(1);
process.exit(-1);
process.exit();
process.exit(failed ? 1 : 0);
process.exitCode = 2;
process.exitCode += 1;
if (process.exitCode === undefined) {
  process.exitCode = failed ? 1 : 0;
}
