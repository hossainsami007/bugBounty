import { NextResponse } from "next/server";
import { database } from "@/lib/database";
import { eligiblePerformance } from "@/lib/supplier-reputation";
import { supplierQuery, supplierSession } from "@/lib/supplier-session";

export async function GET() {
  try {
    const session = await supplierSession();
    if (session instanceof NextResponse) return session;

    // One snapshot for the profile, waiting orders and history.
    const { rows: [profile] } = await database.query(
      `WITH supplier AS (${supplierQuery})
       SELECT s.current_reputation, s.completed_batches,
              (SELECT count(*)::int ${eligiblePerformance}) AS eligible_unbatched,
              COALESCE((
                SELECT json_agg(h ORDER BY h.batch_number DESC) FROM (
                  SELECT id::text AS batch_id, batch_number, order_count, batch_score::text,
                         previous_reputation::text, updated_reputation::text, evaluated_at
                  FROM reputation_batches WHERE supplier_id = s.id
                ) h
              ), '[]'::json) AS history
       FROM supplier_profiles s JOIN supplier ON s.id = supplier.id`,
      [session.participantId, session.walletAddress]
    );
    if (!profile) {
      return NextResponse.json({ success: false, message: "Registered supplier access required." },
        { status: 403 });
    }
    return NextResponse.json({ success: true, ...profile },
      { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ success: false, message: "Unable to retrieve reputation." },
      { status: 500 });
  }
}
