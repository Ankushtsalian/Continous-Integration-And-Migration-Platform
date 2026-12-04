import prices from '../data/prices.json' with { type: 'json' };

export const priceOf = (name) => prices[name];
export const load = () => import('../data/prices.json', { with: { type: 'json' } });
