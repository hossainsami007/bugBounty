
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { jwtVerify } from "jose";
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
    const sessionSecret = process.env.AUTH_SESSION_SECRET;

    if (!sessionSecret) {
      console.error("AUTH_SESSION_SECRET is missing");

      return NextResponse.json(
        { success: false, message: "Server configuration error." },
        { status: 500 }
      );
    }

    const token = (await cookies()).get(
      "bugbounty_session"
    )?.value;

    if (!token) {
      return NextResponse.json(
        { success: false, message: "Buyer login required." },
        { status: 401 }
      );
    }

    let payload;

    try {
      const verified = await jwtVerify(
        token,
        new TextEncoder().encode(sessionSecret),
        { algorithms: ["HS256"] }
      );

      payload = verified.payload;
    } catch {
      return NextResponse.json(
        { success: false, message: "Invalid or expired session." },
        { status: 401 }
      );
    }

    if (
      payload.role !== "company" ||
      typeof payload.participantId !== "string" ||
      typeof payload.walletAddress !== "string"
    ) {
      return NextResponse.json(
        { success: false, message: "Buyer access required." },
        { status: 403 }
      );
    }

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
        $3,
        $4,
        $5::date,
        'created'
      FROM participants AS buyer
      CROSS JOIN supplier_profiles AS supplier
      JOIN participants AS supplier_account
        ON supplier_account.id = supplier.participant_id
      WHERE buyer.id = $1
        AND buyer.participant_type = 1
        AND buyer.active = TRUE
        AND buyer.verified = TRUE
        AND LOWER(buyer.wallet_address) = LOWER($6)
        AND supplier.id = $2
        AND supplier_account.participant_type = 2
        AND supplier_account.active = TRUE
        AND supplier_account.verified = TRUE
        AND supplier.available_capacity >= $4
        AND $5::date >= CURRENT_DATE
      RETURNING
        id,
        buyer_id,
        supplier_id,
        product_name,
        quantity,
        expected_delivery_date::text,
        status
      `,
      [
        payload.participantId,
        supplierId,
        productName,
        quantity,
        expectedDeliveryDate,
        payload.walletAddress,
      ]
    );

    if (result.rowCount !== 1) {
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
  } catch (error) {
    console.error("Purchase order creation failed:", error);

    return NextResponse.json(
      {
        success: false,
        message: "Unable to create purchase order.",
      },
      { status: 500 }
    );
  }
}
