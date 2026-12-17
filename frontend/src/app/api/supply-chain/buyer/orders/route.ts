import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { z } from "zod";

import { database } from "@/lib/database";
import { performanceScore } from "@/lib/order-performance";

import { lockSupplierForReputation } from "@/lib/supplier-reputation";

export const runtime = "nodejs";

const id = z.string().regex(/^[1-9]\d{0,18}$/)
  .refine(value => value.length < 19 || value <= "9223372036854775807");

const sessionSchema = z.object({
  participantId: id,
  walletAddress: z.string().min(1),
  role: z.literal("company"),
});

const decision = z.discriminatedUnion("action", [
  z.strictObject({ orderId: id, action: z.literal("dispute") }),
  z.strictObject({
    orderId: id,
    action: z.literal("verify"),
    deliveryOnTime: z.boolean(),
    qualityAccepted: z.boolean(),
    quantityAccepted: z.boolean(),
  }),
]);

function failure(status: number, message: string) {
  return NextResponse.json({ success: false, message }, { status });
}

async function buyerSession() {
  const secret = process.env.AUTH_SESSION_SECRET;
  if (!secret) return failure(500, "Server configuration error.");
  const token = (await cookies()).get("bugbounty_session")?.value;
  if (!token) return failure(401, "Buyer login required.");
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      algorithms: ["HS256"], requiredClaims: ["exp"],
    });
    const session = sessionSchema.safeParse(payload);
    if (!session.success) return failure(403, "Buyer access required.");
    return session.data;
  } catch {
    return failure(401, "Invalid or expired session.");
  }
}

const buyerQuery = `
  SELECT id FROM participants
  WHERE id = $1 AND LOWER(wallet_address) = LOWER($2)
    AND participant_type = 1 AND active AND verified
`;

export async function GET() {
  try {
    const session = await buyerSession();
    if (session instanceof NextResponse) return session;
    const { rows } = await database.query(
      `WITH buyer AS (${buyerQuery})
       SELECT o.id, o.supplier_id, s.supplier_name, o.product_name, o.quantity,
              o.expected_delivery_date::text, o.status, o.created_at,
              COALESCE(p.verification_status, 'pending') AS verification_status,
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

    // Serialize both decisions on the order, even when no performance row exists.
    const { rows: [order] } = await client.query(
      "SELECT id, supplier_id, status FROM purchase_orders WHERE id = $1 AND buyer_id = $2 FOR UPDATE",
      [input.orderId, session.participantId]
    );
    if (!order) return failure(404, "Purchase order not found.");
    if (order.status !== "delivered") return failure(409, "Only delivered orders can be reviewed.");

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
          quantity_accepted, performance_score, verified_at)
       VALUES ($1, $2::varchar, $3, $4, $5, $6, CASE WHEN $2::varchar = 'verified' THEN clock_timestamp() END)
       ON CONFLICT (order_id) DO UPDATE SET
         verification_status = EXCLUDED.verification_status,
         delivery_on_time = EXCLUDED.delivery_on_time,
         quality_accepted = EXCLUDED.quality_accepted,
         quantity_accepted = EXCLUDED.quantity_accepted,
         performance_score = EXCLUDED.performance_score,
         verified_at = EXCLUDED.verified_at
       WHERE p.reputation_batch_id IS NULL AND
         (p.verification_status = 'pending' OR
          (p.verification_status = 'disputed' AND EXCLUDED.verification_status = 'verified'))
       RETURNING verification_status, delivery_on_time, quality_accepted,
                 quantity_accepted, performance_score, verified_at`,
      [order.id, input.action === "verify" ? "verified" : "disputed", ...indicators]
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
    if (!input.success) return failure(400, "Invalid delivery decision.");
    return await recordDecision(session, input.data);
  } catch {
    return failure(500, "Unable to record delivery decision.");
  }
}
