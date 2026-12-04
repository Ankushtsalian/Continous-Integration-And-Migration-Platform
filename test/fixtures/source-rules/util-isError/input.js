const api = require('util');
if (api.isError(value)) stop();
if (!api.isError(value)) go();
