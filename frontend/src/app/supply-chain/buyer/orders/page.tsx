"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

const endpoint = "/api/supply-chain/buyer/orders";
const questions = [
  ["deliveryOnTime", "Was the delivery on time?"],
  ["qualityAccepted", "Was the quality acceptable?"],
  ["quantityAccepted", "Was the full quantity received?"],
] as const;

type Order = {
  id: string;
  supplier_id: string;
  supplier_name: string;
  product_name: string;
  quantity: number;
  expected_delivery_date: string;
  status: "created" | "accepted" | "delivered" | "completed" | "cancelled";
  verification_status: "pending" | "disputed" | "verified";
  performance_score: string | null;
  verified_at: string | null;
  delivery_on_time: boolean | null;
  quality_accepted: boolean | null;
  quantity_accepted: boolean | null;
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

  async function decide(orderId: string, answers?: FormData) {
    if (pending) return;
    setPending(orderId);
    setError("");
    const body = answers ? {
      orderId, action: "verify",
      deliveryOnTime: answers.get("deliveryOnTime") === "yes",
      qualityAccepted: answers.get("qualityAccepted") === "yes",
      quantityAccepted: answers.get("quantityAccepted") === "yes",
    } : { orderId, action: "dispute" };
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
      <header className="registration-header">
        <div className="registration-wordmark">
          <span>SC</span>
          <div><strong>SUPPLYCHAIN</strong><small>BLOCKCHAIN NETWORK</small></div>
        </div>
        <Link href="/company/dashboard" className="back-link">DASHBOARD</Link>
      </header>
      <section className="registration-layout">
        <div className="registration-intro">
          <p className="registration-number">01 / BUYER</p>
          <h1>Purchase<br /><em>Orders</em></h1>
          <p className="registration-copy">
            Verify a delivery to record its score and complete the order.
            If a problem is unresolved, open a dispute and verify later.
          </p>
          <div className="mt-6 flex flex-wrap gap-6">
            <Link className="back-link" href="/supply-chain/buyer/orders/create">Create order</Link>
            <button className="back-link" onClick={reload} disabled={!!pending}>Refresh orders</button>
          </div>
        </div>
        <div className="grid min-w-0 gap-6 self-start" aria-live="polite">
          {error && <p className="registration-error" role="alert">{error}</p>}
          {!error && !orders && <p>Loading orders…</p>}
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
                  <dt>Verification</dt><dd className="capitalize">{order.verification_status}</dd>
                  {order.verification_status === "verified" && (
                    <>
                      <dt>On time</dt><dd>{order.delivery_on_time ? "Yes" : "No"}</dd>
                      <dt>Quality accepted</dt><dd>{order.quality_accepted ? "Yes" : "No"}</dd>
                      <dt>Full quantity</dt><dd>{order.quantity_accepted ? "Yes" : "No"}</dd>
                      <dt>Verified</dt><dd>{order.verified_at && new Date(order.verified_at).toLocaleString()}</dd>
                      <dt>Performance score</dt><dd><strong>{order.performance_score} / 100</strong></dd>
                    </>
                  )}
                </dl>
                {order.status === "delivered" && order.verification_status !== "verified" && (
                  <form key={order.verification_status} className="grid gap-4 text-sm"
                    onSubmit={event => {
                      event.preventDefault();
                      decide(order.id, new FormData(event.currentTarget));
                    }}>
                    {disputed && <p>Dispute open. No score has been assigned.</p>}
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
                    {!disputed && (
                      <button type="button" className="underline" disabled={!!pending}
                        onClick={() => decide(order.id)}>Open dispute</button>
                    )}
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
