import assert from 'assert';
import data from './data.json' with { type: 'json' };
assert(data);
assert({ type: 'json' });
import('./data.json', { with: { type: 'json' }, assert: { type: 'json' } });
import('./data.json', { with: { type: 'json' } });
