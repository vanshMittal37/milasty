/**
 * Rounds a numeric amount to at most 2 decimal places using Number.EPSILON
 * to avoid IEEE-754 floating-point artifacts (e.g. 687.1600000000001 -> 687.16).
 */
export function roundPrice(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const rounded = Math.round((n + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Formats an amount with at most 2 decimal places while keeping whole numbers clean
 * (e.g. 99 -> "99", 380.16 -> "380.16", 687.1600000000001 -> "687.16").
 */
export function formatPrice(value) {
  return String(roundPrice(value));
}
