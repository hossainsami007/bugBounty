"use client";

import { useState } from "react";

export default function SupplierRegistrationPage() {
  const [supplierName, setSupplierName] = useState("");
  const [productCategory, setProductCategory] = useState("");
  const [availableCapacity, setAvailableCapacity] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);

  async function registerSupplier(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (loading) return;

    setMessage("");
    setLoading(true);

    try {
      const response = await fetch("/api/supply-chain/suppliers", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          supplierName: supplierName.trim(),
          productCategory: productCategory.trim(),
          availableCapacity: Number(availableCapacity),
        }),
      });

      const result = await response.json();
      if (response.status === 401 || response.status === 403) {
        window.location.replace("/");
        return;
      }

      if (response.ok || response.status === 409) {
        window.location.replace("/supply-chain/supplier/dashboard");
        return;
      }

      setMessage(
        `Error ${response.status}: ${result.message ?? "Registration failed."}`
      );
    } catch {
      setMessage("Unable to connect to the server.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="registration-page">
      <section className="registration-layout">
        <div className="registration-intro">
          <p className="registration-number">
            02 / SUPPLIER
          </p>

          <p className="registration-eyebrow">
            SUPPLIER REGISTRATION
          </p>

          <h1>
            Complete your supplier profile
          </h1>

          <p className="registration-copy">
            This wallet has operator approval. Add your trading name, product category
            and maximum units per order to appear in buyer searches. You can then
            accept purchase orders and track your reputation.
          </p>
        </div>

        <div className="registration-card">
          <div className="registration-card-title">
            <div>
              <p>CREATE SUPPLIER PROFILE</p>
              <h2>Supplier</h2>
            </div>

            <span>FINAL STEP</span>
          </div>

            <form
              className="registration-form"
              onSubmit={registerSupplier}
            >
              <div className="registration-field">
                <label htmlFor="supplier-name">
                  Supplier Name
                </label>

                <input
                  id="supplier-name"
                  placeholder="Enter supplier name"
                  value={supplierName}
                  onChange={(event) =>
                    setSupplierName(event.target.value)
                  }
                  required
                  minLength={2}
                  maxLength={200}
                />
              </div>

              <div className="registration-field">
                <label htmlFor="product-category">
                  Product Category
                </label>

                <input
                  id="product-category"
                  placeholder="Enter product category"
                  value={productCategory}
                  onChange={(event) =>
                    setProductCategory(event.target.value)
                  }
                  required
                  minLength={2}
                  maxLength={150}
                />
              </div>

              <div className="registration-field">
                <label htmlFor="available-capacity">
                  Maximum units per purchase order (0 disables new orders)
                </label>

                <input
                  id="available-capacity"
                  type="number"
                  min="0"
                  max="2147483647"
                  step="1"
                  value={availableCapacity}
                  onChange={(event) =>
                    setAvailableCapacity(event.target.value)
                  }
                  required
                />
              </div>

              <button
                type="submit"
                className="registration-submit"
                disabled={loading}
              >
                {loading ? "SAVING…" : "SAVE PROFILE"}
              </button>

              <p className="registration-signature-note">
                Your supplier name and category are visible to verified buyers.
              </p>

              {message && (
                <div className="registration-error" role="alert">
                  <strong>REGISTRATION STATUS</strong>
                  <p>{message}</p>
                </div>
              )}
            </form>
        </div>
      </section>
    </main>
  );
}
