import type { OrderHistoryFields } from "./order-history";

type State = { status: string; verification_status: OrderHistoryFields["verification_status"] };

export default function OrderSummary({ orders }: { orders: State[] }) {
  const groups = ["created", "accepted", "delivered", "disputed", "completed", "cancelled"];
  const totals = new Map<string, number>();
  for (const order of orders) {
    const label = order.verification_status === "disputed" ? "disputed" : order.status;
    totals.set(label, (totals.get(label) ?? 0) + 1);
  }

  return <section aria-label="Order summary">
    <h2 className="mb-3 font-semibold">Order summary · {orders.length} total</h2>
    <dl className="sc-summary">
      {groups.map(label => <div key={label}>
        <dt>{label === "delivered" ? "For review" : label === "created" ? "For acceptance" : label}</dt>
        <dd>{totals.get(label) ?? 0}</dd>
      </div>)}
    </dl>
  </section>;
}
