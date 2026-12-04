import assert from 'assert';
import data from './data.json' with { type: 'json' };
assert(data);
assert({ type: 'json' });
