import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { database } from "./database";
import { verifyParticipantToken } from "./participant-session";

export type AccountRole = "buyer" | "supplier";
type Account = {
  id: string;
  wallet_address: string;
  name: string | null;
  supplier_name: string | null;
  product_category: string | null;
  available_capacity: number | null;
  profile_id: string | null;
};

export async function portalAccount() {
  const token = (await cookies()).get("bugbounty_session")?.value;
  if (!token) return null;
  const secret = process.env.AUTH_SESSION_SECRET;
  if (!secret) throw new Error("Authentication unavailable");
  const claims = await verifyParticipantToken(token, secret).catch(() => null);
  if (!claims?.success) return null;
  const { participantId, walletAddress, role } = claims.data;
  const account: AccountRole = role === "company" ? "buyer" : "supplier";
  const { rows: [participant] } = await database.query<Account>(
    `SELECT p.id, p.wallet_address, COALESCE(NULLIF(p.company_name,''),p.display_name) AS name,
            s.id AS profile_id, s.supplier_name, s.product_category, s.available_capacity
       FROM participants p
       LEFT JOIN supplier_profiles s ON p.participant_type=2 AND s.participant_id=p.id
      WHERE p.id=$1 AND LOWER(p.wallet_address)=LOWER($2) AND p.participant_type=$3
        AND p.active AND p.verified`,
    [participantId, walletAddress, account === "buyer" ? 1 : 2]);
  if (!participant) return null;
  const destination = account === "supplier" && !participant.profile_id
    ? "/supply-chain/supplier/register" : "/supply-chain/" + account + "/dashboard";
  return { ...participant, role: account, destination };
}

export async function requireAccount(role: AccountRole, onboarding = false) {
  const account = await portalAccount();
  if (!account) redirect("/?access=required");
  if (account.role !== role) redirect(account.destination);
  const needsProfile = account.role === "supplier" && !account.profile_id;
  if (needsProfile !== onboarding) redirect(account.destination);
  return account;
}
