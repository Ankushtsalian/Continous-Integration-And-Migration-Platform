'use strict';

const assert = require('assert');
const { encode, normalize } = require('../src/invoice');

assert.deepStrictEqual(normalize({ number: 7, lines: 'a' }), { number: '7', lines: ['a'] });
assert.strictEqual(Buffer.from(encode({ number: '7', lines: [] }), 'base64').toString(), '{"number":"7","lines":[]}');
assert.throws(() => normalize({}), /needs a number/);
