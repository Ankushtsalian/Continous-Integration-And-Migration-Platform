const { types } = require('util');
const { isWebAssemblyCompiledModule } = require('util/types');

if (!types.isWebAssemblyCompiledModule(value)) run();
isWebAssemblyCompiledModule(value);
