const api = require('crypto');
legacyCreateCredentials(options);
new api.Credentials(); // manual

function legacyCreateCredentials(options) {
  return require('tls').createSecureContext(options);
}
