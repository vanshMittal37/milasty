/**
 * Rounds currency values to at most 2 decimal places so IEEE-754 artifacts
 * (e.g. 687.1600000000001) never leak into orders, payment quotes, or API responses.
 */
export function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const rounded = Math.round((n + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}
