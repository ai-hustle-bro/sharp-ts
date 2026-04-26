import { readFileSync } from 'node:fs';

export function identity<T>(x: T): T {
  return x;
}

export { readFileSync };
