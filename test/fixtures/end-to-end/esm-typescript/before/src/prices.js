import prices from '../data/prices.json' assert { type: 'json' };

export const priceOf = (name) => prices[name];
export const load = () => import('../data/prices.json', { assert: { type: 'json' } });
