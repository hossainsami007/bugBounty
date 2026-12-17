// Provisional thesis parameters. Edit these fractions together and redeploy.
// Changes affect new verifications only. Stored scores are never recalculated.
const weights = { T: 1 / 3, Q: 1 / 3, F: 1 / 3 };

const values = Object.values(weights);
if (values.some(w => !Number.isFinite(w) || w < 0) ||
    Math.abs(weights.T + weights.Q + weights.F - 1) > Number.EPSILON) {
  throw new Error("Performance weights must be nonnegative and sum to one.");
}

export function performanceScore(t: boolean, q: boolean, f: boolean) {
  const sum = weights.T * Number(t) + weights.Q * Number(q) + weights.F * Number(f);
  // Round once to the precision of order_performance.performance_score.
  return Math.round(10000 * sum) / 100;
}
