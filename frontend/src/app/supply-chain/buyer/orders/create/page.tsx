
"use client";

import { useState } from "react";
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
  const [supplierId, setSupplierId] = useState("1");
  const [productName, setProductName] = useState(
    "Electronic Components"
  );
  const [quantity, setQuantity] = useState("10");
  const [deliveryDate, setDeliveryDate] = useState(
    "2026-12-20"
  );

  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [createdOrder, setCreatedOrder] =
    useState<CreatedOrder | null>(null);

  async function submitOrder(
    event: React.FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();

    if (submitting || createdOrder) return;

    setSubmitting(true);
    setErrorMessage("");

    try {
      const response = await fetch(
        "/api/supply-chain/orders",
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            supplierId: Number(supplierId),
            productName: productName.trim(),
            quantity: Number(quantity),
            expectedDeliveryDate: deliveryDate,
          }),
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
        "Could not connect to the purchase order service."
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
              Supplier ID *

              <input
                type="number"
                min="1"
                step="1"
                value={supplierId}
                onChange={(event) =>
                  setSupplierId(event.target.value)
                }
                required
                disabled={submitting || !!createdOrder}
              />
            </label>

            <label>
              Quantity *

              <input
                type="number"
                min="1"
                step="1"
                value={quantity}
                onChange={(event) =>
                  setQuantity(event.target.value)
                }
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
              disabled={submitting}
            >
              {submitting
                ? "CREATING PURCHASE ORDER..."
                : "CREATE PURCHASE ORDER"}
            </button>
          )}

          <p className="bounty-form-note">
            This step records the purchase order
            in PostgreSQL. Blockchain integration
            will be implemented separately.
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
