import { buyerSession, buyerQuery, failure } from "@/lib/buyer-session";
import { NextResponse } from "next/server";
import { z } from "zod";

import { database } from "@/lib/database";

export const runtime = "nodejs";

const orderSchema = z.strictObject({
  supplierId: z.number().int().positive().safe(),
  productName: z.string().trim().min(2).max(200).refine(name => !name.includes("\0")),
  quantity: z.number().int().min(1).max(2147483647),
  expectedDeliveryDate: z.iso.date(),
});

type OrderRow = {
  id: string;
  buyer_id: string;
  supplier_id: string;
  product_name: string;
  quantity: number;
  expected_delivery_date: string;
  status: string;
};

export async function POST(request: Request) {
  try {
    const session = await buyerSession();
    if (session instanceof NextResponse) return session;

    const key = z.string().uuid().safeParse(request.headers.get("Idempotency-Key"));
    if (!key.success) return failure(400, "Supply a UUID Idempotency-Key for this order.");

    let body: unknown;

    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, message: "Invalid JSON body." },
        { status: 400 }
      );
    }

    const validation = orderSchema.safeParse(body);

    if (!validation.success) {
      return NextResponse.json(
        { success: false, message: "Check the supplier, product, positive whole-unit quantity and expected date." },
        { status: 400 }
      );
    }

    const {
      supplierId,
      productName,
      quantity,
      expectedDeliveryDate,
    } = validation.data;

    const client = await database.connect();
    let committed = false;
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      const buyer = await client.query(buyerQuery + " FOR SHARE", [session.participantId, session.walletAddress]);
      if (!buyer.rowCount) return failure(403, "Verified buyer access required.");

      const values = [session.participantId, supplierId, productName, quantity, expectedDeliveryDate, key.data];
      const find = async () => (await client.query<OrderRow>(
        `SELECT id, buyer_id, supplier_id, product_name, quantity, expected_delivery_date::text, status
         FROM purchase_orders WHERE buyer_id=$1 AND request_id=$2`, [session.participantId, key.data])).rows[0];

      // Replay even if the order has since been cancelled or the supplier's limit changed.
      let order = await find();
      let created = false;
      if (!order) {
        const result = await client.query<OrderRow>(`
          INSERT INTO purchase_orders (
            buyer_id, request_id, supplier_id, product_name, quantity, expected_delivery_date
          )
          SELECT $1::bigint, $6::uuid, supplier.id, $3, $4, $5::date
          FROM supplier_profiles AS supplier
          JOIN participants AS account ON account.id = supplier.participant_id
          WHERE supplier.id = $2 AND account.participant_type = 2
            AND account.active AND account.verified
            AND supplier.available_capacity >= $4 AND $5::date >= CURRENT_DATE
          FOR SHARE OF supplier, account
          ON CONFLICT (buyer_id, request_id) DO NOTHING
          RETURNING id, buyer_id, supplier_id, product_name, quantity,
                    expected_delivery_date::text, status
        `, values);
        created = result.rowCount === 1;
        // A concurrent insert can win after the first SELECT. A new statement
        // sees its committed row under READ COMMITTED.
        order = result.rows[0] ?? await find();
      }
      if (!order) return failure(400, "Check supplier eligibility, the maximum units per order and the delivery date.");
      if (order.supplier_id !== String(supplierId) || order.product_name !== productName ||
          order.quantity !== quantity || order.expected_delivery_date !== expectedDeliveryDate) {
        return failure(409, "This request ID was used for a different order.");
      }
      await client.query("COMMIT");
      committed = true;
      return NextResponse.json({ success: true, order,
        message: created ? "Purchase order created." : "Existing purchase order returned.",
      }, { status: created ? 201 : 200 });
    } finally {
      try {
        if (!committed) await client.query("ROLLBACK");
      } finally {
        client.release();
      }
    }
  } catch {
    console.error("Purchase order creation failed.");

    return NextResponse.json(
      {
        success: false,
        message: "Unable to create purchase order.",
      },
      { status: 500 }
    );
  }
}
