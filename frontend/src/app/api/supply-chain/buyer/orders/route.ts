import { buyerQuery, buyerSession, failure, id, type sessionSchema } from "@/lib/buyer-session";
import { NextResponse } from "next/server";
import { z } from "zod";

import { database } from "@/lib/database";
import { performanceScore } from "@/lib/order-performance";

import { lockSupplierForReputation } from "@/lib/supplier-reputation";

export const runtime = "nodejs";

const note = z.string().trim().min(1).max(1000).refine(value => !value.includes("\0"));
const decision = z.discriminatedUnion("action", [
  z.strictObject({ orderId: id, action: z.literal("cancel") }),
  z.strictObject({ orderId: id, action: z.literal("dispute"), reason: note }),
  z.strictObject({
    orderId: id,
    action: z.literal("verify"),
    deliveryOnTime: z.boolean(),
    qualityAccepted: z.boolean(),
    quantityAccepted: z.boolean(),
    resolution: note.optional(),
  }),
]);

export async function GET() {
  try {
    const session = await buyerSession();
    if (session instanceof NextResponse) return session;
    const { rows } = await database.query(
      `WITH buyer AS (${buyerQuery})
       SELECT o.id, o.supplier_id, s.supplier_name, o.product_name, o.quantity,
              o.expected_delivery_date::text, o.status, o.created_at,
              o.accepted_at, o.delivered_at, o.cancelled_at, p.dispute_reason, p.disputed_at, p.resolution_note,
              CASE WHEN o.status <> 'cancelled' THEN COALESCE(p.verification_status, 'pending') END AS verification_status,
              p.delivery_on_time, p.quality_accepted, p.quantity_accepted,
              CASE WHEN p.verification_status = 'verified' THEN p.performance_score END AS performance_score,
              CASE WHEN p.verification_status = 'verified' THEN p.verified_at END AS verified_at
       FROM buyer
       LEFT JOIN purchase_orders o ON o.buyer_id = buyer.id
       LEFT JOIN supplier_profiles s ON s.id = o.supplier_id
       LEFT JOIN order_performance p ON p.order_id = o.id
       ORDER BY o.created_at DESC, o.id DESC`,
      [session.participantId, session.walletAddress]
    );
    if (!rows.length) return failure(403, "Verified buyer access required.");
    return NextResponse.json(
      { success: true, orders: rows.filter(order => order.id !== null) },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch {
    return failure(500, "Unable to retrieve purchase orders.");
  }
}

async function recordDecision(session: z.infer<typeof sessionSchema>, input: z.infer<typeof decision>) {
  const client = await database.connect();
  let committed = false;
  try {
    await client.query("BEGIN");
    const buyer = await client.query(buyerQuery + " FOR SHARE", [
      session.participantId, session.walletAddress,
    ]);
    if (!buyer.rowCount) return failure(403, "Verified buyer access required.");

    // Serialize cancellation and review on the same order the supplier updates.
    const { rows: [order] } = await client.query(
      "SELECT id, supplier_id, status FROM purchase_orders WHERE id = $1 AND buyer_id = $2 FOR UPDATE",
      [input.orderId, session.participantId]
    );
    if (!order) return failure(404, "Purchase order not found.");
    if (input.action === "cancel") {
      if (order.status !== "created") return failure(409, "Only orders awaiting acceptance can be cancelled.");
      const changed = await client.query(
        `UPDATE purchase_orders SET status='cancelled', cancelled_at=clock_timestamp()
         WHERE id=$1 AND buyer_id=$2 AND status='created'
           AND NOT EXISTS (SELECT 1 FROM order_performance WHERE order_id=$1)
         RETURNING id, status, cancelled_at`, [order.id, session.participantId]);
      if (!changed.rowCount) return failure(409, "Order cannot be cancelled.");
      await client.query("COMMIT");
      committed = true;
      return NextResponse.json({ success: true, order: changed.rows[0] });
    }
    if (order.status !== "delivered") return failure(409, "Only delivered orders can be reviewed.");

    const prior = await client.query(
      "SELECT verification_status FROM order_performance WHERE order_id=$1", [order.id]);
    const disputed = prior.rows[0]?.verification_status === "disputed";
    if (input.action === "verify" && disputed !== !!input.resolution) {
      return failure(409, disputed ? "Explain how the dispute was resolved before verifying." : "No dispute is open.");
    }

    // Lock order: buyer, delivered order, supplier, then performance rows.
    // The processor never locks other purchase orders.
    const processBatches = input.action === "verify"
      ? await lockSupplierForReputation(client, order.supplier_id) : null;
    const indicators = input.action === "verify"
      ? [input.deliveryOnTime, input.qualityAccepted, input.quantityAccepted,
         performanceScore(input.deliveryOnTime, input.qualityAccepted, input.quantityAccepted)]
      : [null, null, null, null];

    const { rows: [performance] } = await client.query(
      `INSERT INTO order_performance AS p
         (order_id, verification_status, delivery_on_time, quality_accepted,
          quantity_accepted, performance_score, verified_at, dispute_reason, disputed_at)
       VALUES ($1, $2::varchar, $3, $4, $5, $6, CASE WHEN $2::varchar = 'verified' THEN clock_timestamp() END,
               $7, CASE WHEN $2::varchar = 'disputed' THEN clock_timestamp() END)
       ON CONFLICT (order_id) DO UPDATE SET
         verification_status = EXCLUDED.verification_status,
         delivery_on_time = EXCLUDED.delivery_on_time,
         quality_accepted = EXCLUDED.quality_accepted,
         quantity_accepted = EXCLUDED.quantity_accepted,
         performance_score = EXCLUDED.performance_score,
         verified_at = EXCLUDED.verified_at,
         dispute_reason = COALESCE(p.dispute_reason, EXCLUDED.dispute_reason),
         disputed_at = COALESCE(p.disputed_at, EXCLUDED.disputed_at),
         resolution_note = $8
       WHERE p.reputation_batch_id IS NULL AND
         ((p.verification_status = 'pending' AND $8 IS NULL) OR
          (p.verification_status = 'disputed' AND EXCLUDED.verification_status = 'verified' AND $8 IS NOT NULL))
       RETURNING verification_status, delivery_on_time, quality_accepted,
                 quantity_accepted, performance_score, verified_at, dispute_reason, disputed_at, resolution_note`,
      [order.id, input.action === "verify" ? "verified" : "disputed", ...indicators,
        input.action === "dispute" ? input.reason : null, input.action === "verify" ? input.resolution ?? null : null]
    );
    if (!performance) return failure(409, "This decision has already been recorded.");

    if (processBatches) {
      const changed = await client.query(
        `UPDATE purchase_orders SET status = 'completed'
         WHERE id = $1 AND buyer_id = $2 AND status = 'delivered'`,
        [order.id, session.participantId]
      );
      if (changed.rowCount !== 1) return failure(409, "Order could not be completed.");
      await processBatches();
      order.status = "completed";
    }
    await client.query("COMMIT");
    committed = true;
    return NextResponse.json({ success: true, order: { id: order.id, status: order.status, ...performance } });
  } finally {
    try {
      if (!committed) await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }
}

export async function PATCH(request: Request) {
  try {
    const session = await buyerSession();
    if (session instanceof NextResponse) return session;
    const input = decision.safeParse(await request.json().catch(() => null));
    if (!input.success) return failure(400, "Invalid order action. Dispute and resolution notes must contain 1–1000 characters.");
    return await recordDecision(session, input.data);
  } catch {
    return failure(500, "Unable to record delivery decision.");
  }
}
