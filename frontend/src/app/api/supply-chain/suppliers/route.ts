import { supplierSession, supplierAccountQuery } from "@/lib/supplier-session";
import { NextResponse } from "next/server";
import { z } from "zod";

import { database } from "@/lib/database";

export const runtime = "nodejs";

const supplierSchema = z.object({
  supplierName: z.string().trim().min(2).max(200),
  productCategory: z.string().trim().min(2).max(150),
  availableCapacity: z.number().int().min(0).max(2147483647),
});

export async function POST(request: Request) {
  try {
    const session = await supplierSession();
    if (session instanceof NextResponse) return session;

    const body: unknown = await request.json().catch(() => null);
    const validation = supplierSchema.safeParse(body);

    if (!validation.success) {
      return NextResponse.json(
        {
          success: false,
          message: "Check supplier details. Maximum units per order must be an integer from 0 to 2147483647.",
          errors: validation.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const {
      supplierName,
      productCategory,
      availableCapacity,
    } = validation.data;

    const result = await database.query(
      `WITH account AS (${supplierAccountQuery} FOR SHARE), registered AS (
       INSERT INTO supplier_profiles (
         participant_id,
         supplier_name,
         product_category,
         available_capacity
       )
       SELECT id, $3, $4, $5 FROM account
       ON CONFLICT (participant_id) DO NOTHING
       RETURNING id, participant_id, supplier_name,
                 product_category, available_capacity,
                 current_reputation, completed_batches
       ) SELECT registered.* FROM account LEFT JOIN registered ON TRUE`,
      [
        session.participantId,
        session.walletAddress,
        supplierName,
        productCategory,
        availableCapacity,
      ]
    );

    if (!result.rowCount) {
      return NextResponse.json({ success: false, message: "Supplier not authorized." }, { status: 403 });
    }
    if (!result.rows[0].id) {
      return NextResponse.json(
        {
          success: false,
          message: "Supplier profile already exists.",
        },
        { status: 409 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        message: "Supplier registered successfully.",
        supplier: result.rows[0],
      },
      { status: 201 }
    );
  } catch {
    console.error("Supplier registration failed.");

    return NextResponse.json(
      {
        success: false,
        message: "Supplier registration failed.",
      },
      { status: 500 }
    );
  }
}
