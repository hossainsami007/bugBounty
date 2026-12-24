import { redirect } from "next/navigation";
import { portalAccount } from "@/lib/portal-account";
import Access from "./supply-chain/access";

export default async function Home({ searchParams }: { searchParams: Promise<{ access?: string }> }) {
  const participant = await portalAccount();
  if (participant) redirect(participant.destination);
  return <Access signInRequired={(await searchParams).access === "required"} />;
}
