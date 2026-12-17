import { NextResponse } from "next/server";
import { z } from "zod";
import { buyerQuery, buyerSession, failure } from "@/lib/buyer-session";
import { database } from "@/lib/database";

export const runtime = "nodejs";

const filters = z.strictObject({
  category: z.string().trim().min(2).max(150).refine(value => !value.includes("\0")).optional(),
  quantity: z.string().regex(/^[1-9]\d{0,9}$/).transform(Number)
    .pipe(z.number().max(2147483647)).optional(),
});

export async function GET(request: Request) {
  try {
    const session = await buyerSession();
    if (session instanceof NextResponse) return session;

    const params = new URL(request.url).searchParams;
    const parsed = filters.safeParse(Object.fromEntries(params));
    if (!parsed.success || params.size !== Object.keys(parsed.data).length) {
      return failure(400, "Use one category (2–150 characters) and a positive whole quantity up to 2147483647.");
    }
    const { category, quantity } = parsed.data;
    // Keep an authorized buyer row even when no supplier matches.
    const { rows } = await database.query(
      `WITH buyer AS (${buyerQuery}), eligible AS (
         SELECT s.id, s.supplier_name, s.product_category, s.available_capacity,
                s.current_reputation, s.completed_batches
         FROM supplier_profiles s JOIN participants p ON p.id = s.participant_id
         WHERE p.participant_type = 2 AND p.active AND p.verified
           AND ($3::text IS NULL OR LOWER(s.product_category) = LOWER($3))
           AND ($4::integer IS NULL OR s.available_capacity >= $4)
       )
       SELECT eligible.* FROM buyer LEFT JOIN eligible ON TRUE
       ORDER BY current_reputation DESC, eligible.id ASC`,
      [session.participantId, session.walletAddress, category ?? null, quantity ?? null]
    );
    if (!rows.length) return failure(403, "Verified buyer access required.");
    return NextResponse.json(
      { success: true, suppliers: rows.filter(row => row.id !== null) },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch {
    return failure(500, "Unable to retrieve suppliers.");
  }
}
