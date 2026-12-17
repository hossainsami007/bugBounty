import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { z } from "zod";

export const id = z.string().regex(/^[1-9]\d{0,18}$/)
  .refine(value => value.length < 19 || value <= "9223372036854775807");

export const sessionSchema = z.object({
  participantId: id,
  walletAddress: z.string().min(1),
  role: z.literal("company"),
});

export function failure(status: number, message: string) {
  return NextResponse.json({ success: false, message }, { status });
}

export async function buyerSession() {
  const secret = process.env.AUTH_SESSION_SECRET;
  if (!secret) return failure(500, "Server configuration error.");
  const token = (await cookies()).get("bugbounty_session")?.value;
  if (!token) return failure(401, "Buyer login required.");
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      algorithms: ["HS256"], requiredClaims: ["exp"],
    });
    const session = sessionSchema.safeParse(payload);
    if (!session.success) return failure(403, "Buyer access required.");
    return session.data;
  } catch {
    return failure(401, "Invalid or expired session.");
  }
}

export const buyerQuery = `
  SELECT id FROM participants
  WHERE id = $1 AND LOWER(wallet_address) = LOWER($2)
    AND participant_type = 1 AND active AND verified
`;