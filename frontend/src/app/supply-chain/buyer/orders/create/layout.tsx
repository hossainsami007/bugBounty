import { NextResponse } from "next/server";
import { buyerQuery, buyerSession } from "@/lib/buyer-session";
import { database } from "@/lib/database";

export default async function BuyerAccess({ children }: { children: React.ReactNode }) {
  const session = await buyerSession();
  if (!(session instanceof NextResponse)) {
    const buyer = await database.query(buyerQuery, [session.participantId, session.walletAddress]);
    if (buyer.rowCount) return children;
  }
  return <main className="p-8">Sign in with an active, verified buyer account to create an order.</main>;
}
