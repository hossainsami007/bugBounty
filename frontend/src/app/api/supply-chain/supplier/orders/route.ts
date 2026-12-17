import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { z } from "zod";

import { database } from "@/lib/database";

export const runtime = "nodejs";

const id = z.string().regex(/^[1-9]\d{0,18}$/)
  .refine((value) => value.length < 19 || value <= "9223372036854775807");

const sessionSchema = z.object({
  participantId: id,
  walletAddress: z.string().min(1),
  role: z.enum(["tester", "bug_hunter"]),
});

const actionSchema = z.strictObject({
  orderId: id,
  action: z.enum(["accept", "deliver"]),
});

function failure(status: number, message: string) {
  return NextResponse.json({ success: false, message }, { status });
}

async function supplierSession() {
  const secret = process.env.AUTH_SESSION_SECRET;
  if (!secret) return failure(500, "Server configuration error.");

  const token = (await cookies()).get("bugbounty_session")?.value;
  if (!token) return failure(401, "Supplier login required.");

  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      algorithms: ["HS256"],
      requiredClaims: ["exp"],
    });
    const session = sessionSchema.safeParse(payload);
    if (!session.success) return failure(403, "Supplier access required.");
    return session.data;
  } catch {
    return failure(401, "Invalid or expired session.");
  }
}

// Resolve the profile from the signed session inside each database statement.
const supplierQuery = `
  SELECT s.id
  FROM supplier_profiles AS s
  JOIN participants AS p ON p.id = s.participant_id
  WHERE p.id = $1 AND LOWER(p.wallet_address) = LOWER($2)
    AND p.participant_type = 2 AND p.active AND p.verified
`;

export async function GET() {
  try {
    const session = await supplierSession();
    if (session instanceof NextResponse) return session;

    // A registered supplier with no orders still produces one left-join row.
    const { rows } = await database.query(
      `WITH supplier AS (${supplierQuery})
       SELECT o.id, o.buyer_id, o.supplier_id, o.product_name, o.quantity,
              o.expected_delivery_date::text, o.status, o.created_at
       FROM supplier
       LEFT JOIN purchase_orders AS o ON o.supplier_id = supplier.id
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
         UPDATE purchase_orders AS o SET status = $5
         FROM supplier
         WHERE o.supplier_id = supplier.id AND o.id = $3 AND o.status = $4
         RETURNING o.id, o.status
       )
       SELECT o.id, changed.status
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
