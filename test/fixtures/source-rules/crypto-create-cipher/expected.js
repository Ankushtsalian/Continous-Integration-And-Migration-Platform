const api = require('crypto');
legacyCreateCipher('aes-256-cbc', password);
legacyCreateDecipher('aes-256-cbc', password);

function legacyCreateCipher(algorithm, password, options) {
  const crypto = require('crypto');
  const info = crypto.getCipherInfo(algorithm);
  if (!info) {
    throw new Error('Unknown cipher');
  }
  const secret = typeof password === 'string' ? Buffer.from(password, 'utf8') : password;
  const ivLength = info.ivLength || 0;
  let block = Buffer.alloc(0);
  let derived = Buffer.alloc(0);
  while (derived.length < info.keyLength + ivLength) {
    block = crypto.createHash('md5').update(block).update(secret).digest();
    derived = Buffer.concat([derived, block]);
  }
  const key = derived.subarray(0, info.keyLength);
  const iv = ivLength > 0 ? derived.subarray(info.keyLength, info.keyLength + ivLength) : null;
  return crypto.createCipheriv(algorithm, key, iv, options);
}

function legacyCreateDecipher(algorithm, password, options) {
  const crypto = require('crypto');
  const info = crypto.getCipherInfo(algorithm);
  if (!info) {
    throw new Error('Unknown cipher');
  }
  const secret = typeof password === 'string' ? Buffer.from(password, 'utf8') : password;
  const ivLength = info.ivLength || 0;
  let block = Buffer.alloc(0);
  let derived = Buffer.alloc(0);
  while (derived.length < info.keyLength + ivLength) {
    block = crypto.createHash('md5').update(block).update(secret).digest();
    derived = Buffer.concat([derived, block]);
  }
  const key = derived.subarray(0, info.keyLength);
  const iv = ivLength > 0 ? derived.subarray(info.keyLength, info.keyLength + ivLength) : null;
  return crypto.createDecipheriv(algorithm, key, iv, options);
}
