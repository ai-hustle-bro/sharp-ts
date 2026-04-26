import { resolve } from 'node:path';

export function identity<T>(x: T): T {
  return x;
}

export { resolve };
