import { computeOrderTotal } from './lib';

export function reportTotals(items: ReadonlyArray<{ price: number; qty: number }>): string {
  return `Subtotal: ${computeOrderTotal(items)}`;
}
