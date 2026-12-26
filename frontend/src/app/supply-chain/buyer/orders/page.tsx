"use client";

import AuditEvidencePanel from "../../audit-evidence";
import OrderSummary from "../../order-summary";
import { OrderHistory, type OrderHistoryFields } from "../../order-history";
import SupplierRanking from "../supplier-ranking";
import Link from "next/link";
import { useEffect, useState } from "react";

const endpoint = "/api/supply-chain/buyer/orders";
const questions = [
  ["deliveryOnTime", "Was the delivery on time?"],
  ["qualityAccepted", "Was the quality acceptable?"],
  ["quantityAccepted", "Was the full quantity received?"],
] as const;

type Order = OrderHistoryFields & {
  id: string;
  supplier_id: string;
  supplier_name: string;
  product_name: string;
  quantity: number;
  expected_delivery_date: string;
  status: "created" | "accepted" | "delivered" | "completed" | "cancelled";
  performance_score: string | null;
};

export default function BuyerOrdersPage() {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function loadOrders() {
      try {
        const response = await fetch(endpoint, {
          credentials: "same-origin", cache: "no-store", signal: controller.signal,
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
    setRefresh(value => value + 1);
  }

  async function decide(orderId: string, action: "verify" | "cancel" | "dispute", answers?: FormData) {
    if (pending) return;
    setPending(orderId);
    setError("");
    const body = action === "verify" && answers ? {
      resolution: answers.get("resolution") ?? undefined,
      orderId, action: "verify",
      deliveryOnTime: answers.get("deliveryOnTime") === "yes",
      qualityAccepted: answers.get("qualityAccepted") === "yes",
      quantityAccepted: answers.get("quantityAccepted") === "yes",
    } : action === "dispute" ? { orderId, action, reason: answers?.get("reason") } : { orderId, action };
    try {
      const response = await fetch(endpoint, {
        method: "PATCH", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) {
        setOrders(null);
        setError(result.message);
        return;
      }
      setOrders(current => current?.map(order =>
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
          <p className="registration-number">01 / BUYER</p>
          <h2 className="sc-title">Buyer dashboard</h2>
          <p className="registration-copy">
            Assess timeliness, quality and quantity after the supplier records delivery.
            If a problem is unresolved, open a dispute and verify later.
            Open a verified order’s audit evidence to check its stored batch commitment.
          </p>
          <div className="mt-6 flex flex-wrap gap-6">
            <Link className="back-link" href="/supply-chain/buyer/orders/create">Create order</Link>
            <button className="back-link" onClick={reload} disabled={!!pending}>Refresh orders and ranking</button>
          </div>
        </div>
        <div className="grid min-w-0 gap-6 self-start" aria-live="polite">
          {error && <p className="registration-error" role="alert">{error}</p>}
          {!error && !orders && <p>Loading orders…</p>}
          <SupplierRanking key={refresh} />
          <section id="orders" aria-label="Buyer orders">{orders && <OrderSummary orders={orders} />}</section>
          {orders?.length === 0 && <p>No purchase orders yet.</p>}
          {orders?.map(order => {
            const disputed = order.verification_status === "disputed";
            return (
              <article className="registration-card wrap-anywhere" key={order.id}>
                <div className="registration-card-title">
                  <div><p>ORDER #{order.id}</p><h2>{order.product_name}</h2></div>
                  <span>{order.status.toUpperCase()}</span>
                </div>
                <dl className="my-6 grid grid-cols-2 gap-3 text-sm">
                  <dt>Supplier</dt><dd>{order.supplier_name} (#{order.supplier_id})</dd>
                  <dt>Quantity</dt><dd>{order.quantity}</dd>
                  <dt>Expected delivery</dt><dd>{order.expected_delivery_date}</dd>
                  <dt>Verification</dt><dd className="capitalize">{order.status === "cancelled" ? "Not applicable" : order.verification_status}</dd>
                  {order.verification_status === "verified" && (
                    <>
                      <dt>Performance score</dt><dd><strong>{order.performance_score} / 100</strong></dd>
                    </>
                  )}
                  <OrderHistory order={order} />
                </dl>
                {order.status === "completed" && order.verification_status === "verified" &&
                  <AuditEvidencePanel role="buyer" id={order.id} />}
                {order.status === "created" && (
                  <button type="button" disabled={!!pending} className="underline"
                    onClick={() => {
                      if (window.confirm("Cancel this order before the supplier accepts it?")) decide(order.id, "cancel");
                    }}>Cancel order</button>
                )}
                {order.status === "delivered" && !disputed && (
                  <form className="mb-6 grid gap-2" onSubmit={event => {
                    event.preventDefault();
                    decide(order.id, "dispute", new FormData(event.currentTarget));
                  }}>
                    <label>Reason for dispute (shared with the supplier)
                      <textarea name="reason" maxLength={1000} required className="block w-full border" />
                    </label>
                    <button type="submit" className="underline" disabled={!!pending}>Open dispute</button>
                  </form>
                )}
                {order.status === "delivered" && order.verification_status !== "verified" && (
                  <form key={order.verification_status} className="grid gap-4 text-sm"
                    onSubmit={event => {
                      event.preventDefault();
                      decide(order.id, "verify", new FormData(event.currentTarget));
                    }}>
                    {disputed && (
                      <label>How was the dispute resolved? The supplier can see this note.
                        <textarea name="resolution" required maxLength={1000} className="block w-full border" />
                      </label>
                    )}
                    <p>Buyer assessment against the expected date and order requirements</p>
                    {questions.map(([name, question]) => (
                      <fieldset key={name} disabled={!!pending}>
                        <legend className="mb-1 font-semibold">{question}</legend>
                        {["yes", "no"].map(value => (
                          <label key={value} className="mr-6 inline-flex items-center gap-2 capitalize">
                            <input type="radio" name={name} value={value} required />{value}
                          </label>
                        ))}
                      </fieldset>
                    ))}
                    <p>Verification is final, including when you answer No.</p>
                    <button className="registration-submit" type="submit" disabled={!!pending}>
                      {pending === order.id ? "Saving…" : disputed ? "Resolve and verify" : "Verify delivery"}
                    </button>
                  </form>
                )}
              </article>
            );
          })}
        </div>
      </section>
    </main>
  );
}
