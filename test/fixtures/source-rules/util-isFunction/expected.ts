import { promisify } from 'util';
import { isFunction as callable } from 'util';

export function call(callback: unknown): void {
  if (typeof (callback as Function) === 'function') {
    promisify(callback as any);
  }
}
export type Check = typeof callable; // manual
callable(call); // manual
