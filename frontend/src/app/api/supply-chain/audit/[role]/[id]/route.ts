import { NextResponse } from "next/server";
import { buyerQuery, buyerSession } from "@/lib/buyer-session";
import { supplierQuery, supplierSession } from "@/lib/supplier-session";
import { id, failure } from "@/lib/participant-session";
import { database } from "@/lib/database";
import { evidenceRecord, type EvidenceRow } from "@/lib/procurement-evidence";

export const runtime = "nodejs";

const target = {
  buyer: `SELECT o.id AS resource, o.supplier_id, p.reputation_batch_id AS batch_id,
        CASE WHEN o.status = 'cancelled' THEN 'cancelled'
             WHEN p.verification_status = 'disputed' THEN 'disputed'
             WHEN o.status = 'completed' AND p.verification_status = 'verified' THEN 'awaiting_batch'
             ELSE 'awaiting_verification' END AS waiting
      FROM account a JOIN purchase_orders o ON o.buyer_id=a.id
      LEFT JOIN order_performance p ON p.order_id=o.id
      WHERE o.id=$3 AND (p.reputation_batch_id IS NULL OR
        (o.status='completed' AND p.verification_status='verified'))`,
  supplier: `SELECT b.id AS resource, b.supplier_id, b.id AS batch_id, NULL::text AS waiting
      FROM account a JOIN reputation_batches b ON b.supplier_id=a.id WHERE b.id=$3`,
};

// Authorization, resource, snapshot, original membership and history share one
// statement snapshot. No participant ID or wallet is accepted from the URL.
async function read(role: "buyer" | "supplier", resource: string) {
  const session = role === "buyer" ? await buyerSession() : await supplierSession();
  if (session instanceof NextResponse) return session;
  const { rows: [row] } = await database.query<EvidenceRow>(`
    WITH account AS (${role === "buyer" ? buyerQuery : supplierQuery}), target AS (${target[role]})
    SELECT t.resource::text, t.waiting,
      CASE WHEN b.id IS NOT NULL THEN json_build_object(
        'batch_id', b.id::text, 'supplier_id', b.supplier_id::text, 'batch_number', b.batch_number,
        'order_count', b.order_count, 'batch_score', b.batch_score::text,
        'previous_reputation', b.previous_reputation::text, 'updated_reputation', b.updated_reputation::text
      ) END AS batch,
      q.status, q.dataset_namespace, q.payload_version, q.canonical_payload, q.payload_digest,
      q.audit_key, q.attempt_count, q.submitted_hash, q.transaction_hash, q.receipt_status,
      q.block_number::text, q.block_hash, q.chain_id, q.contract_address, q.genesis_hash,
      q.runtime_hash, q.writer_address, q.receipt_writer_address, q.deployment_block::text,
      q.gas_used::text, q.gas_price::text,
      (SELECT json_agg(json_build_object(
        'id', p.id::text, 'order_id', p.order_id::text, 'delivery_on_time', p.delivery_on_time,
        'quality_accepted', p.quality_accepted, 'quantity_accepted', p.quantity_accepted,
        'performance_score', p.performance_score::text,
        'verified_at', to_char(p.verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      )) FROM order_performance p JOIN purchase_orders o ON o.id=p.order_id
        WHERE p.reputation_batch_id=q.reputation_batch_id AND p.verification_status='verified'
          AND o.supplier_id=b.supplier_id AND o.status='completed') AS members,
      COALESCE((SELECT json_agg(h ORDER BY h.seq DESC) FROM (
        SELECT id AS seq, status, attempt_number, recorded_at FROM procurement_audit_submission_history
        WHERE outbox_id=q.id ORDER BY id DESC LIMIT 12
      ) h), '[]'::json) AS history
    FROM account LEFT JOIN target t ON TRUE
    LEFT JOIN reputation_batches b ON b.id=t.batch_id AND b.supplier_id=t.supplier_id
    LEFT JOIN procurement_audit_outbox q ON q.reputation_batch_id=b.id
    WHERE t.batch_id IS NULL OR b.id IS NOT NULL`,
    [session.participantId, session.walletAddress, resource]);
  if (!row) return failure(403, "Verified participant access required.");
  if (!row.resource) return failure(404, "Audit resource not found.");
  return evidenceRecord(role, row);
}

type Context = { params: Promise<{ role: string; id: string }> };

export async function GET(request: Request, context: Context) {
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", Vary: "Cookie" };
  try {
    const { role, id: resource } = await context.params;
    if ((role !== "buyer" && role !== "supplier") || !id.safeParse(resource).success) {
      return NextResponse.json({ success: false, message: "Invalid audit request." }, { status: 400, headers });
    }
    const record = await read(role, resource);
    if (record instanceof NextResponse) {
      for (const [key, value] of Object.entries(headers)) record.headers.set(key, value);
      return record;
    }
    if (new URL(request.url).searchParams.get("download") === "1") {
      return new NextResponse(JSON.stringify(record, null, 2) + "\n", { headers: {
        ...headers, "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": 'attachment; filename="procurement-' + role + '-' + resource + '.json"',
      } });
    }
    return NextResponse.json({ success: true, evidence: record }, { headers });
  } catch {
    return NextResponse.json({ success: false, message: "Unable to load audit evidence." }, { status: 500, headers });
  }
}
