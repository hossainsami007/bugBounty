import Link from "next/link";
import { requireAccount, type AccountRole } from "@/lib/portal-account";
import Logout from "./logout";
import "./portal.css";

export default async function Workspace({ role, children, onboarding = false }: {
  role: AccountRole;
  children: React.ReactNode;
  onboarding?: boolean;
}) {
  const account = await requireAccount(role, onboarding);
  return <div className="procurement">
    <nav className="sc-nav" aria-label="Procurement">
      <Link className="sc-mark" href={account.destination}>Supply Ledger</Link>
      {!onboarding && <>
        <Link href={account.destination}>My dashboard</Link>
        {role === "buyer" && <Link href="/supply-chain/buyer/orders/create">Find suppliers & order</Link>}
        <Link href={"/supply-chain/" + role + "/orders#orders"}>Manage orders</Link>
      </>}
      <Logout />
    </nav>
    <section className="sc-identity" aria-label="Signed-in participant">
      <div>
        <span className="sc-label">Verified {role} · Participant #{account.id}</span>
        <h1>{account.name || account.supplier_name || "Participant #" + account.id}</h1>
        <p className="sc-address">{account.wallet_address}</p>
      </div>
      {account.profile_id && <div>
        <span className="sc-label">Supplier profile #{account.profile_id}</span>
        <h2>{account.supplier_name}</h2>
        <p>{account.product_category} · Maximum units per order: {account.available_capacity}</p>
      </div>}
    </section>
    {children}
  </div>;
}
