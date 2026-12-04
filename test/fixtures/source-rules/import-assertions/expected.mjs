import data from './data.json' with { type: 'json' };
import other from './other.json' with{ type: 'json' };
export { default as more } from './more.json' with { type: 'json' };
export const load = () => import('./data.json', { with: { type: 'json' } });
