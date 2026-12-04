import assert from 'node:assert/strict';
import { load, priceOf } from '../src/prices.js';
import { total } from '../src/total.ts';

assert.equal(priceOf('apple'), 3);
assert.equal((await load()).default.apple, 3);
assert.equal(total(['apple', 'apple']), 6);
