import type { PoolClient } from "pg";
import { enqueueBatch } from "./procurement-audit.ts";

// Provisional implementation settings, not experimental findings.
export const reputationDefaults = Object.freeze({ k: 3, alpha: 0.5 });

// Alias the outer supplier profile as s. Migration 008 makes order_id unique.
export const eligiblePerformance = `
  FROM order_performance p
  JOIN purchase_orders o ON o.id = p.order_id
  WHERE o.supplier_id = s.id AND o.status = 'completed'
    AND p.verification_status = 'verified'
    AND p.performance_score BETWEEN 0 AND 100
    AND isfinite(p.verified_at)
    AND p.reputation_batch_id IS NULL
`;

// Caller owns a READ COMMITTED transaction. Lock before writing performance,
// then run the returned processor on that same client before committing.
export async function lockSupplierForReputation(
  client: PoolClient, supplierId: string,
  { k, alpha }: { k: number; alpha: number } = reputationDefaults
) {
  if (!Number.isSafeInteger(k) || k <= 0 || k > 2147483647) {
    throw new RangeError("Batch size must be a positive PostgreSQL integer.");
  }
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    throw new RangeError("Historical weight must be strictly between zero and one.");
  }
  const supplier = await client.query(
    "SELECT id FROM supplier_profiles WHERE id = $1 FOR NO KEY UPDATE", [supplierId]
  );
  if (!supplier.rowCount) throw new Error("Supplier profile missing.");

  return async function processCompleteBatches() {
    // Each statement sees earlier batches and the last lock holder's commit.
    // Use numeric arithmetic and round only at storage, including for the mean.
    for (;;) {
      const { rows: [batch] } = await client.query(
        `WITH selected AS (
           SELECT candidates.* FROM supplier_profiles s
           CROSS JOIN LATERAL (
             SELECT p.id, p.performance_score ${eligiblePerformance}
             ORDER BY p.verified_at, p.id LIMIT $2 FOR UPDATE OF p
           ) candidates WHERE s.id = $1
         ), stats AS (
           SELECT avg(performance_score) AS score FROM selected HAVING count(*) = $2
         ), added AS (
           INSERT INTO reputation_batches
             (supplier_id, batch_number, order_count, batch_score,
              previous_reputation, updated_reputation, evaluated_at)
           SELECT s.id, s.completed_batches + 1, $2, stats.score, s.current_reputation,
                  $3::numeric * s.current_reputation + (1 - $3::numeric) * stats.score,
                  clock_timestamp()
           FROM supplier_profiles s CROSS JOIN stats WHERE s.id = $1
           RETURNING id, updated_reputation, batch_number
         ), linked AS (
           UPDATE order_performance p SET reputation_batch_id = added.id
           FROM selected, added WHERE p.id = selected.id AND p.reputation_batch_id IS NULL
           RETURNING p.id
         ), advanced AS (
           UPDATE supplier_profiles s SET current_reputation = added.updated_reputation,
             completed_batches = added.batch_number FROM added WHERE s.id = $1
           RETURNING s.id
         )
         SELECT added.id::text AS id, $3::numeric::text AS alpha,
                (SELECT count(*)::int FROM linked) AS linked,
                EXISTS (SELECT FROM advanced) AS advanced FROM added`,
        [supplierId, k, alpha]
      );
      if (!batch) return;
      if (!batch.advanced || batch.linked !== k) throw new Error("Incomplete reputation update.");
      await enqueueBatch(client, batch.id, k, batch.alpha);
    }
  };
}
