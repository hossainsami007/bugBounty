
"use client";

import Link from "next/link";
import { useState } from "react";

export default function SupplierRegistrationPage() {
  const [supplierName, setSupplierName] = useState("Thesis Test Supplier");
  const [productCategory, setProductCategory] = useState("Electronics");
  const [availableCapacity, setAvailableCapacity] = useState("100");
  const [message, setMessage] = useState("");
  const [supplierId, setSupplierId] = useState<string | null>(null);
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

      if (response.ok) {
        setSupplierId(String(result.supplier.id));
        return;
      }

      if (response.status === 409) {
        setMessage(
          "A supplier profile already exists for this wallet. " +
          "Your previous registration has been preserved."
        );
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
      <header className="registration-header">
        <div className="registration-wordmark">
          <span>SC</span>

          <div>
            <strong>SUPPLYCHAIN</strong>
            <small>BLOCKCHAIN NETWORK</small>
          </div>
        </div>

        <Link href="/" className="back-link">
          BACK TO HOME
        </Link>
      </header>

      <section className="registration-layout">
        <div className="registration-intro">
          <p className="registration-number">
            02 / SUPPLIER
          </p>

          <p className="registration-eyebrow">
            SUPPLIER REGISTRATION
          </p>

          <h1>
            Become a
            <br />
            <em>Supplier</em>
          </h1>

          <p className="registration-copy">
            Join a blockchain-powered supply chain network.
            Manage product availability, fulfill purchase
            orders, and build a trusted supplier reputation
            through verified delivery performance.
          </p>

          <div className="registration-process">
            <div>
              <span>01</span>
              <p>Create your supplier profile</p>
            </div>

            <div>
              <span>02</span>
              <p>Verify your supplier account</p>
            </div>

            <div>
              <span>03</span>
              <p>Fulfill orders and build reputation</p>
            </div>
          </div>
        </div>

        <div className="registration-card">
          <div className="registration-card-title">
            <div>
              <p>CREATE SUPPLIER PROFILE</p>
              <h2>Supplier</h2>
            </div>

            <span>STEP 01</span>
          </div>

          {supplierId !== null ? (
            <div className="registration-complete">
              <div className="complete-check">
                ✓
              </div>

              <h2>Supplier Registered</h2>

              <p>
                Your supplier profile has been created
                successfully.
                <br />
                Supplier ID: {supplierId}
              </p>
            </div>
          ) : (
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
                {loading ? "REGISTERING..." : "REGISTER SUPPLIER"}
              </button>

              <p className="registration-signature-note">
                A verified supplier login session is required.
              </p>

              {message && (
                <div className="registration-error" role="alert">
                  <strong>REGISTRATION STATUS</strong>
                  <p>{message}</p>
                </div>
              )}
            </form>
          )}
        </div>
      </section>
    </main>
  );
}
