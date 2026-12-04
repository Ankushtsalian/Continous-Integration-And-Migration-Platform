const api = require('crypto');
api.createHash('shake128', { outputLength: 16 });
api.createHash('shake256', { outputLength: 32 }).update(x);
