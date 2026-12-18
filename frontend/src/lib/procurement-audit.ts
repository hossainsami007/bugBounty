import { keccak256, toUtf8Bytes } from "ethers";
import type { PoolClient } from "pg";
import { z } from "zod";

const namespace = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const id = z.string().regex(/^[1-9][0-9]{0,18}$/)
  .refine(value => value.length < 19 || value <= "9223372036854775807");
const count = z.int32().positive();
const score = z.string().regex(/^(?:[0-9]|[1-9][0-9]|100)(?:\.[0-9]{1,2})?$/)
  .refine(value => !value.startsWith("100") || /^100(?:\.00?)?$/.test(value))
  .transform(value => {
    const [whole, fraction = ""] = value.split(".");
    return whole + "." + fraction.padEnd(2, "0");
  });

// Strict schemas also construct fresh objects in v1 field order.
const record = z.strictObject({
  id,
  order_id: id,
  delivery_on_time: z.boolean(),
  quality_accepted: z.boolean(),
  quantity_accepted: z.boolean(),
  performance_score: score,
  verified_at: z.iso.datetime({ precision: 6 }).refine(value => !value.startsWith("0000")),
});
const snapshot = z.strictObject({
  version: z.literal(1),
  dataset_namespace: namespace,
  batch_id: id,
  supplier_id: id,
  batch_number: count,
  order_count: count,
  batch_score: score,
  previous_reputation: score,
  updated_reputation: score,
  parameters: z.strictObject({
    k: count,
    alpha: z.string().regex(/^0\.[0-9]*[1-9][0-9]*$/).transform(value => value.replace(/0+$/, "")),
  }),
  records: z.array(record),
});

export function digestUtf8(text: string) {
  return keccak256(toUtf8Bytes(text));
}

export function auditKey(dataset: string, batchId: string) {
  return digestUtf8(JSON.stringify(["ProcurementAudit", 1, namespace.parse(dataset), id.parse(batchId)]));
}

export function canonicalBatch(input: unknown) {
  const data = snapshot.parse(input);
  const { records, order_count: size } = data;
  if (size !== data.parameters.k || size !== records.length ||
      new Set(records.map(row => row.id)).size !== size ||
      new Set(records.map(row => row.order_id)).size !== size) {
    throw new Error("Invalid audit batch membership.");
  }
  records.sort((a, b) => {
    if (a.verified_at !== b.verified_at) return a.verified_at < b.verified_at ? -1 : 1;
    return a.id.length - b.id.length || (a.id === b.id ? 0 : a.id < b.id ? -1 : 1);
  });
  const payload = JSON.stringify(data);
  return { payload, digest: digestUtf8(payload), key: auditKey(data.dataset_namespace, data.batch_id) };
}

// Read after the data-modifying CTE so linked rows and rounded values are visible.
// Keep timestamps out of pg's millisecond Date parser.
export async function enqueueBatch(client: PoolClient, batchId: string, k: number, alpha: string) {
  const dataset = namespace.parse(process.env.PROCUREMENT_DATASET_NAMESPACE);
  const { rows: [batch] } = await client.query(
    `SELECT id::text AS batch_id, supplier_id::text, batch_number, order_count,
            batch_score::text, previous_reputation::text, updated_reputation::text
       FROM reputation_batches WHERE id = $1`, [batchId]
  );
  const { rows: records } = await client.query(
    `SELECT p.id::text, p.order_id::text, p.delivery_on_time, p.quality_accepted,
            p.quantity_accepted, p.performance_score::text,
            to_char(p.verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS verified_at
       FROM order_performance p JOIN purchase_orders o ON o.id = p.order_id
      WHERE p.reputation_batch_id = $1 AND p.verification_status = 'verified'
        AND o.supplier_id = $2 AND o.status = 'completed'
        AND p.verified_at >= TIMESTAMPTZ '0001-01-01 00:00:00+00'`, [batchId, batch.supplier_id]
  );
  const version = 1;
  const { key, payload, digest } = canonicalBatch({
    version, dataset_namespace: dataset, ...batch, parameters: { k, alpha }, records,
  });
  await client.query(
    `INSERT INTO procurement_audit_outbox
       (reputation_batch_id, dataset_namespace, payload_version, audit_key, canonical_payload, payload_digest)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [batchId, dataset, version, key, payload, digest]
  );
}
