import { NextResponse } from "next/server";
import { z } from "zod";
import { id, supplierQuery, supplierSession } from "@/lib/supplier-session";
import { database } from "@/lib/database";

export const runtime = "nodejs";

const actionSchema = z.strictObject({
  orderId: id,
  action: z.enum(["accept", "deliver"]),
});

function failure(status: number, message: string) {
  return NextResponse.json({ success: false, message }, { status });
}

export async function GET() {
  try {
    const session = await supplierSession();
    if (session instanceof NextResponse) return session;

    // A registered supplier with no orders still produces one left-join row.
    const { rows } = await database.query(
      `WITH supplier AS (${supplierQuery})
       SELECT o.id, o.buyer_id, o.supplier_id, o.product_name, o.quantity,
              o.expected_delivery_date::text, o.status, o.created_at, o.accepted_at, o.delivered_at, o.cancelled_at,
              p.verification_status, p.verified_at, p.dispute_reason, p.disputed_at, p.resolution_note,
              p.delivery_on_time, p.quality_accepted, p.quantity_accepted
       FROM supplier
       LEFT JOIN purchase_orders AS o ON o.supplier_id = supplier.id
       LEFT JOIN order_performance p ON p.order_id = o.id
       ORDER BY o.created_at DESC, o.id DESC`,
      [session.participantId, session.walletAddress]
    );

    if (!rows.length) return failure(403, "Registered supplier access required.");
    return NextResponse.json(
      { success: true, orders: rows.filter((order) => order.id !== null) },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch {
    return failure(500, "Unable to retrieve purchase orders.");
  }
}

export async function PATCH(request: Request) {
  try {
    const session = await supplierSession();
    if (session instanceof NextResponse) return session;

    const input = actionSchema.safeParse(await request.json().catch(() => null));
    if (!input.success) return failure(400, "Invalid order ID or action.");

    const { orderId, action } = input.data;
    const [from, to] = action === "accept"
      ? ["created", "accepted"]
      : ["accepted", "delivered"];

    // The UPDATE itself checks ownership and prior status, including after a
    // concurrent writer releases its row lock. Never reveal another owner's ID.
    const { rows } = await database.query(
      `WITH supplier AS (${supplierQuery}),
       changed AS (
         UPDATE purchase_orders AS o SET status = $5::varchar,
           accepted_at = CASE WHEN $5::varchar = 'accepted' THEN clock_timestamp() ELSE o.accepted_at END,
           delivered_at = CASE WHEN $5::varchar = 'delivered' THEN clock_timestamp() ELSE o.delivered_at END
         FROM supplier
         WHERE o.supplier_id = supplier.id AND o.id = $3 AND o.status = $4
         RETURNING o.id, o.status, o.accepted_at, o.delivered_at
       )
       SELECT o.id, changed.status, changed.accepted_at, changed.delivered_at
       FROM supplier
       LEFT JOIN purchase_orders AS o ON o.supplier_id = supplier.id AND o.id = $3
       LEFT JOIN changed ON changed.id = o.id`,
      [session.participantId, session.walletAddress, orderId, from, to]
    );

    const order = rows[0];
    if (!order) return failure(403, "Registered supplier access required.");
    if (!order.id) return failure(404, "Purchase order not found.");
    if (!order.status) return failure(409, "Order status does not allow this action.");

    return NextResponse.json({ success: true, order });
  } catch {
    return failure(500, "Unable to update purchase order.");
  }
}
