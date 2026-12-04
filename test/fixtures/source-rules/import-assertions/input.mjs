import data from './data.json' assert { type: 'json' };
import other from './other.json' assert{ type: 'json' };
export { default as more } from './more.json' assert { type: 'json' };
export const load = () => import('./data.json', { assert: { type: 'json' } });
