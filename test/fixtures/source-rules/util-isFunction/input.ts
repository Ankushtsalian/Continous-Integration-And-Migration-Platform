import { isFunction, promisify } from 'util';
import { isFunction as callable } from 'util';

export function call(callback: unknown): void {
  if (isFunction(callback as Function)) {
    promisify(callback as any);
  }
}
export type Check = typeof callable; // manual
callable(call); // manual
