import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { isAddress } from "ethers";
import { z } from "zod";

export const id = z.string().regex(/^[1-9]\d{0,18}$/)
  .refine(value => value.length < 19 || value <= "9223372036854775807");

export const participantClaims = z.object({
  participantId: id,
  walletAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/).refine(value => isAddress(value)),
  role: z.enum(["company", "tester", "bug_hunter"]),
});

export function failure(status: number, message: string) {
  return NextResponse.json({ success: false, message }, { status });
}

export async function verifyParticipantToken(token: string, secret: string) {
  const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
    algorithms: ["HS256"],
    requiredClaims: ["exp"],
  });
  return participantClaims.safeParse(payload);
}

export async function participantSession(account: "Buyer" | "Supplier") {
  const secret = process.env.AUTH_SESSION_SECRET;
  if (!secret) return failure(500, "Server configuration error.");
  const token = (await cookies()).get("bugbounty_session")?.value;
  if (!token) return failure(401, account + " login required.");
  try {
    const session = await verifyParticipantToken(token, secret);
    if (!session.success || (session.data.role === "company") !== (account === "Buyer")) {
      return failure(403, account + " access required.");
    }
    return session.data;
  } catch {
    return failure(401, "Invalid or expired session.");
  }
}
