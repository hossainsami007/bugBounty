
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { z } from "zod";

import { database } from "@/lib/database";

export const runtime = "nodejs";

const supplierSchema = z.object({
  supplierName: z.string().trim().min(2).max(200),
  productCategory: z.string().trim().min(2).max(150),
  availableCapacity: z.number().int().min(0),
});

type ParticipantRow = {
  id: string;
  wallet_address: string;
  participant_type: number;
  active: boolean;
  verified: boolean;
};

export async function POST(request: Request) {
  try {
    const sessionSecret = process.env.AUTH_SESSION_SECRET;

    if (!sessionSecret) {
      throw new Error("AUTH_SESSION_SECRET is missing");
    }

    const token = (await cookies()).get(
      "bugbounty_session"
    )?.value;

    if (!token) {
      return NextResponse.json(
        { success: false, message: "Login required." },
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
        { success: false, message: "Invalid session." },
        { status: 401 }
      );
    }

    if (
      typeof payload.participantId !== "string" ||
      typeof payload.walletAddress !== "string" ||
      !["tester", "bug_hunter"].includes(
        String(payload.role)
      )
    ) {
      return NextResponse.json(
        { success: false, message: "Supplier access required." },
        { status: 403 }
      );
    }

    const body: unknown = await request.json();
    const validation = supplierSchema.safeParse(body);

    if (!validation.success) {
      return NextResponse.json(
        {
          success: false,
          message: "Invalid supplier information.",
          errors: validation.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const participant = await database.query<ParticipantRow>(
      `SELECT id, wallet_address, participant_type,
              active, verified
       FROM participants
       WHERE id = $1
       LIMIT 1`,
      [payload.participantId]
    );

    const account = participant.rows[0];

    if (
      !account ||
      Number(account.participant_type) !== 2 ||
      !account.active ||
      !account.verified ||
      account.wallet_address.toLowerCase() !==
        payload.walletAddress.toLowerCase()
    ) {
      return NextResponse.json(
        { success: false, message: "Supplier not authorized." },
        { status: 403 }
      );
    }

    const {
      supplierName,
      productCategory,
      availableCapacity,
    } = validation.data;

    const result = await database.query(
      `INSERT INTO supplier_profiles (
         participant_id,
         supplier_name,
         product_category,
         available_capacity
       )
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (participant_id) DO NOTHING
       RETURNING id, participant_id, supplier_name,
                 product_category, available_capacity,
                 current_reputation, completed_batches`,
      [
        account.id,
        supplierName,
        productCategory,
        availableCapacity,
      ]
    );

    if (result.rowCount !== 1) {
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
  } catch (error) {
    console.error("Supplier registration error:", error);

    return NextResponse.json(
      {
        success: false,
        message: "Supplier registration failed.",
      },
      { status: 500 }
    );
  }
}
