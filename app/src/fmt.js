import { displayPrefix } from './currency.js';
// Per-share prices can be tiny (a founder's $0.00001 a share): show enough decimals that they never read as $0.00.
export function priceDigits(n) {
  const a = Math.abs(Number(n) || 0);
  return a > 0 && a < 0.01 ? Math.min(10, Math.max(4, Math.ceil(-Math.log10(a)) + 1)) : 4;
}
export const sharePrice = (n) => displayPrefix() + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: priceDigits(n) });
