import { isFunction } from './guards';
type Util = { isFunction(value: unknown): boolean };
declare const util: Util;
util.isFunction(isFunction);
