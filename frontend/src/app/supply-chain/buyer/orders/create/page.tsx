
"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";

type CreatedOrder = {
  id: string;
  buyer_id: string;
  supplier_id: string;
  product_name: string;
  quantity: number;
  expected_delivery_date: string;
  status: string;
};

export default function CreatePurchaseOrderPage() {
  const [supplierId, setSupplierId] = useState("");
  const [category, setCategory] = useState("");
  const [revision, setRevision] = useState(0);
  function refresh() {
    setSupplierId("");
    setRevision(value => value + 1);
  }
  const [productName, setProductName] = useState(
    "Electronic Components"
  );
  const [quantity, setQuantity] = useState("10");
  const [deliveryDate, setDeliveryDate] = useState("");

  const intent = useRef<{ body: string; key: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [createdOrder, setCreatedOrder] =
    useState<CreatedOrder | null>(null);

  async function submitOrder(
    event: React.FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();

    if (!supplierId || submitting || createdOrder) return;

    setSubmitting(true);
    setErrorMessage("");

    try {
      const body = JSON.stringify({
        supplierId: Number(supplierId),
        productName: productName.trim(),
        quantity: Number(quantity),
        expectedDeliveryDate: deliveryDate,
      });
      if (intent.current?.body !== body) intent.current = { body, key: crypto.randomUUID() };
      const response = await fetch(
        "/api/supply-chain/orders",
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": intent.current.key,
          },
          body,
        }
      );

      const result = await response.json();

      if (!response.ok) {
        setErrorMessage(
          `Error ${response.status}: ${
            result.message || "Order creation failed."
          }`
        );
        return;
      }

      setCreatedOrder(result.order);
    } catch {
      setErrorMessage(
        "Order not confirmed. Retry unchanged to reuse the request ID, or check your orders before starting a new request."
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="bounty-create-page">
      <header className="bounty-create-header">
        <div>
          <Link href="/company/dashboard">
            ← Dashboard
          </Link>

          <p>VERIFIED BUYER</p>
        </div>

        <div>
          <strong>THESIS TEST BUYER</strong>
          <small>SUPPLY CHAIN NETWORK</small>
        </div>
      </header>

      <section className="bounty-create-layout">
        <div className="bounty-create-intro">
          <p>03</p>

          <span>NEW PURCHASE ORDER</span>

          <h1>
            CREATE
            <br />
            AN ORDER.
          </h1>

          <p>
            Select a registered supplier, specify
            your product requirements, and establish
            an expected delivery date.
          </p>
        </div>

        <form
          className="bounty-create-form"
          onSubmit={submitOrder}
        >
          <div className="bounty-form-heading">
            <div>
              <span>ORDER DETAILS</span>
              <h2>Purchase order configuration</h2>
            </div>

            <span>01 / 01</span>
          </div>

          <label>
            Product Name *

            <input
              type="text"
              value={productName}
              onChange={(event) =>
                setProductName(event.target.value)
              }
              placeholder="Electronic Components"
              minLength={2}
              maxLength={200}
              required
              disabled={submitting || !!createdOrder}
            />
          </label>

          <div className="bounty-form-grid">
            <label>
              Product category (optional)
              <input value={category} maxLength={150} minLength={2}
                placeholder="All categories" disabled={submitting || !!createdOrder}
                onChange={event => {
                  setCategory(event.target.value);
                  setSupplierId("");
                }}
              />
            </label>

            <label>
              Quantity (units per order) *

              <input
                type="number"
                min="1"
                step="1"
                value={quantity}
                max="2147483647"
                onChange={event => {
                  setQuantity(event.target.value);
                  setSupplierId("");
                }}
                required
                disabled={submitting || !!createdOrder}
              />
            </label>

            <label>
              Expected Delivery Date *

              <input
                type="date"
                value={deliveryDate}
                onChange={(event) =>
                  setDeliveryDate(event.target.value)
                }
                required
                disabled={submitting || !!createdOrder}
              />
            </label>
          </div>

          {!createdOrder && (
            <SupplierPicker key={JSON.stringify([category, quantity, revision])}
              category={category.trim()} quantity={quantity} selected={supplierId}
              select={setSupplierId} refresh={refresh} disabled={submitting} />
          )}

          {errorMessage && (
            <div className="registration-error" role="alert">
              <strong>ORDER CREATION FAILED</strong>
              <p>{errorMessage}</p>
            </div>
          )}

          {!createdOrder && (
            <button
              type="submit"
              className="bounty-authorize-button"
              disabled={submitting || !supplierId}
            >
              {submitting
                ? "CREATING PURCHASE ORDER..."
                : "CREATE PURCHASE ORDER"}
            </button>
          )}

          <p className="bounty-form-note">
            The supplier limit applies to each order. Placing an order does not reserve stock.
          </p>

          {createdOrder && (
            <div
              className="bounty-authorization-success"
              role="status"
            >
              <h3>Purchase Order Created Successfully</h3>
                <Link href="/supply-chain/buyer/orders" className="underline">
                  Manage purchase orders
                </Link>

              <p>
                Order ID: {createdOrder.id}
              </p>

              <p>
                Product: {createdOrder.product_name}
              </p>

              <p>
                Quantity: {createdOrder.quantity}
              </p>

              <p>
                Status: {createdOrder.status}
              </p>
            </div>
          )}
        </form>
      </section>
    </main>
  );
}

type Supplier = {
  id: string;
  supplier_name: string;
  product_category: string;
  available_capacity: number;
  current_reputation: string;
  completed_batches: number;
};

function SupplierPicker({ category, quantity, selected, select, refresh, disabled }: {
  category: string;
  quantity: string;
  selected: string;
  select: (id: string) => void;
  refresh: () => void;
  disabled: boolean;
}) {
  const [rows, setRows] = useState<Supplier[] | null>(null);
  const [error, setError] = useState("");

  // The parent remounts the picker on each filter change or refresh.
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const params = new URLSearchParams();
      if (category) params.set("category", category);
      if (quantity) params.set("quantity", quantity);
      try {
        const response = await fetch("/api/supply-chain/buyer/suppliers?" + params, {
          signal: controller.signal, cache: "no-store",
        });
        const result = await response.json();
        if (response.ok) setRows(result.suppliers);
        else setError(result.message || "Unable to load suppliers.");
      } catch {
        if (!controller.signal.aborted) setError("Unable to reach the supplier list. Try refreshing.");
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [category, quantity]);

  return (
    <fieldset disabled={disabled} className="mt-8 min-w-0 text-sm">
      <legend className="font-bold text-lg">Choose a supplier</legend>
      <div className="flex justify-between gap-3 my-3">
        <p>Ranked by reputation. A new supplier starts at 50 with zero batches.</p>
        <button type="button" className="underline cursor-pointer" onClick={refresh}>Refresh</button>
      </div>
      <div role="status">
        {error || (rows === null ? "Loading suppliers…" :
          rows.length === 0 ? "No eligible suppliers. Try another category or quantity." :
          rows.length + " matching suppliers")}
      </div>
      <div className="mt-3 grid gap-2 max-h-96 overflow-y-auto">
        {rows?.map((supplier, index) => (
          <button key={supplier.id} type="button" aria-pressed={selected === supplier.id}
            className="flex flex-wrap items-center justify-between gap-2 border border-stone-300 p-4 text-left cursor-pointer aria-pressed:bg-green-50 aria-pressed:border-green-800 focus-visible:outline-offset-[-3px]"
            onClick={() => select(supplier.id)}>
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <strong>#{index + 1} · {supplier.supplier_name}</strong>
              <span className="block">{supplier.product_category} · Maximum units per order: {supplier.available_capacity}</span>
              <span className="block">Reputation {supplier.current_reputation} · Completed batches {supplier.completed_batches}</span>
            </span>
            <span className="font-bold">{selected === supplier.id ? "✓ Selected" : "Select"}</span>
          </button>
        ))}
      </div>
    </fieldset>
  );
}
