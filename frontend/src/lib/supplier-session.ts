import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { z } from "zod";

export const id = z.string().regex(/^[1-9]\d{0,18}$/)
  .refine((value) => value.length < 19 || value <= "9223372036854775807");

const sessionSchema = z.object({
  participantId: id,
  walletAddress: z.string().min(1),
  role: z.enum(["tester", "bug_hunter"]),
});

function failure(status: number, message: string) {
  return NextResponse.json({ success: false, message }, { status });
}

export async function supplierSession() {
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
export const supplierQuery = `
  SELECT s.id
  FROM supplier_profiles AS s
  JOIN participants AS p ON p.id = s.participant_id
  WHERE p.id = $1 AND LOWER(p.wallet_address) = LOWER($2)
    AND p.participant_type = 2 AND p.active AND p.verified
`;
