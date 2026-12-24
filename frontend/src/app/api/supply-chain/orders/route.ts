import { buyerSession, buyerQuery, failure } from "@/lib/buyer-session";
import { NextResponse } from "next/server";
import { z } from "zod";

import { database } from "@/lib/database";

export const runtime = "nodejs";

const orderSchema = z.object({
  supplierId: z.number().int().positive().safe(),
  productName: z.string().trim().min(2).max(200),
  quantity: z.number().int().min(1).max(2147483647),
  expectedDeliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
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
        { success: false, message: "Invalid order information." },
        { status: 400 }
      );
    }

    const {
      supplierId,
      productName,
      quantity,
      expectedDeliveryDate,
    } = validation.data;

    const deliveryDate = new Date(
      expectedDeliveryDate + "T00:00:00Z"
    );

    if (
      Number.isNaN(deliveryDate.getTime()) ||
      deliveryDate.toISOString().slice(0, 10) !==
        expectedDeliveryDate
    ) {
      return NextResponse.json(
        { success: false, message: "Invalid delivery date." },
        { status: 400 }
      );
    }

    const result = await database.query<OrderRow>(
      `
      WITH buyer AS (${buyerQuery} FOR SHARE), created AS (
      INSERT INTO purchase_orders (
        buyer_id,
        supplier_id,
        product_name,
        quantity,
        expected_delivery_date,
        status
      )
      SELECT
        buyer.id,
        supplier.id,
        $4,
        $5,
        $6::date,
        'created'
      FROM buyer
      CROSS JOIN supplier_profiles AS supplier
      JOIN participants AS supplier_account
        ON supplier_account.id = supplier.participant_id
      WHERE supplier.id = $3
        AND supplier_account.participant_type = 2
        AND supplier_account.active = TRUE
        AND supplier_account.verified = TRUE
        AND supplier.available_capacity >= $5
        AND $6::date >= CURRENT_DATE
      RETURNING
        id,
        buyer_id,
        supplier_id,
        product_name,
        quantity,
        expected_delivery_date::text,
        status
      ) SELECT created.* FROM buyer LEFT JOIN created ON TRUE
      `,
      [
        session.participantId,
        session.walletAddress,
        supplierId,
        productName,
        quantity,
        expectedDeliveryDate,
      ]
    );

    if (!result.rowCount) return failure(403, "Verified buyer access required.");
    if (!result.rows[0].id) {
      return NextResponse.json(
        {
          success: false,
          message:
            "Order could not be created. Check buyer verification, " +
            "supplier eligibility, capacity and delivery date.",
        },
        { status: 400 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        message: "Purchase order created successfully.",
        order: result.rows[0],
      },
      { status: 201 }
    );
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
