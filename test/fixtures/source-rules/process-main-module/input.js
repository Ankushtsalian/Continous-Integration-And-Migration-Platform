const file = process.mainModule.filename;
if (process.mainModule === module) start();
process.mainModule = other; // manual
