const api = require('tls');
legacyParseCertString(text);

function legacyParseCertString(text) {
  const result = Object.create(null);
  for (const line of text.split('\n')) {
    const index = line.indexOf('=');
    if (index > 0) {
      const key = line.slice(0, index);
      const value = line.slice(index + 1);
      result[key] = key in result ? [].concat(result[key], value) : value;
    }
  }
  return result;
}
