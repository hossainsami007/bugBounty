"use client";

import AuditEvidencePanel from "../../audit-evidence";
import OrderSummary from "../../order-summary";
import { OrderHistory, type OrderHistoryFields } from "../../order-history";

import { useEffect, useState } from "react";

type Order = OrderHistoryFields & {
  id: string;
  buyer_id: string;
  product_name: string;
  quantity: number;
  expected_delivery_date: string;
  status: "created" | "accepted" | "delivered" | "completed" | "cancelled";
};

const endpoint = "/api/supply-chain/supplier/orders";

type Reputation = {
  current_reputation: string;
  completed_batches: number;
  eligible_unbatched: number;
  history: {
    batch_id: string;
    batch_number: number;
    order_count: number;
    batch_score: string;
    previous_reputation: string;
    updated_reputation: string;
    evaluated_at: string;
  }[];
};

function ReputationCard() {
  const [profile, setProfile] = useState<Reputation | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/supply-chain/supplier/reputation", {
      cache: "no-store", signal: controller.signal,
    }).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!controller.signal.aborted) setProfile(data);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, []);

  return (
    <section className="registration-card">
      <h2 className="text-xl font-semibold">Supplier reputation</h2>
      {failed && <p role="alert">Unable to load reputation. Try refreshing.</p>}
      {!failed && !profile && <p>Loading reputation…</p>}
      {profile && <>
        <dl className="grid grid-cols-[1fr_auto] gap-3 my-6 text-sm">
          <dt>Current reputation</dt><dd>{profile.current_reputation} / 100</dd>
          <dt>Completed batches</dt><dd>{profile.completed_batches}</dd>
          <dt>Verified orders awaiting a batch</dt><dd>{profile.eligible_unbatched}</dd>
        </dl>
        {profile.history.length === 0 && <p>No reputation batches yet.</p>}
        {profile.history.length > 0 && <details>
          <summary className="cursor-pointer">Reputation batch history and audit evidence</summary>
          <ol className="max-h-72 overflow-auto divide-y text-sm">
            {profile.history.map(batch => (
              <li key={batch.batch_number} className="py-3">
                <strong>Batch #{batch.batch_number} · {batch.previous_reputation} → {batch.updated_reputation}</strong>
                <p>{batch.order_count} orders · Mean {batch.batch_score}</p>
                <time dateTime={batch.evaluated_at}>{new Date(batch.evaluated_at).toLocaleString()}</time>
                <AuditEvidencePanel role="supplier" id={batch.batch_id} />
              </li>
            ))}
          </ol>
        </details>}
      </>}
    </section>
  );
}

export default function SupplierOrdersPage() {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function loadOrders() {
      try {
        const response = await fetch(endpoint, {
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        });
        const result = await response.json();
        if (controller.signal.aborted) return;
        if (response.ok) setOrders(result.orders);
        else setError(result.message);
      } catch {
        if (!controller.signal.aborted) setError("Unable to load orders.");
      }
    }
    loadOrders();
    return () => controller.abort();
  }, [refresh]);

  function reload() {
    setOrders(null);
    setError("");
    setRefresh((value) => value + 1);
  }

  async function updateOrder(orderId: string, action: "accept" | "deliver") {
    if (pending) return;
    setPending(orderId);
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId, action }),
      });
      const result = await response.json();
      if (!response.ok) {
        setOrders(null);
        setError(result.message);
        return;
      }
      setOrders((current) => current?.map((order) =>
        order.id === orderId ? { ...order, ...result.order } : order
      ) ?? null);
    } catch {
      setOrders(null);
      setError("Update could not be confirmed. Refresh to check the order.");
    } finally {
      setPending(null);
    }
  }

  return (
    <main className="registration-page">
      <section className="registration-layout">
        <div className="registration-intro">
          <p className="registration-number">02 / SUPPLIER</p>
          <h2 className="sc-title">Supplier dashboard</h2>
          <p className="registration-copy">
            Accept an order to confirm you can fulfill it. Mark it as delivered
            only after the buyer receives the goods. The buyer assesses timeliness, quality and quantity.
          </p>
          <button className="back-link mt-6" onClick={reload} disabled={!!pending}>
            Refresh orders and reputation
          </button>
        </div>
        <div className="grid min-w-0 gap-6 self-start" aria-live="polite">
          <ReputationCard key={refresh} />
          {error && <p className="registration-error" role="alert">{error}</p>}
          {!error && !orders && <p>Loading orders…</p>}
          <section id="orders" aria-label="Assigned orders">{orders && <OrderSummary orders={orders} />}</section>
          {orders?.length === 0 && <p>No purchase orders assigned yet.</p>}
          {orders?.map((order) => {
            const action = order.status === "created" ? "accept"
              : order.status === "accepted" ? "deliver" : null;
            return (
              <article className="registration-card wrap-anywhere" key={order.id}>
                <div className="registration-card-title">
                  <div>
                    <p>ORDER #{order.id}</p>
                    <h2>{order.product_name}</h2>
                  </div>
                  <span>{order.status.toUpperCase()}</span>
                </div>
                <dl className="grid grid-cols-2 gap-3 my-6 text-sm">
                  <dt>Buyer ID</dt><dd>{order.buyer_id}</dd>
                  <dt>Quantity</dt><dd>{order.quantity}</dd>
                  <dt>Expected delivery</dt><dd>{order.expected_delivery_date}</dd>
                  <OrderHistory order={order} />
                </dl>
                {action && (
                  <button
                    className="registration-submit"
                    disabled={pending !== null}
                    onClick={() => updateOrder(order.id, action)}
                  >
                    {pending === order.id ? "Updating…" :
                      action === "accept" ? "Accept Order" : "Mark as Delivered"}
                  </button>
                )}
              </article>
            );
          })}
        </div>
      </section>
    </main>
  );
}
