
"use client";

import { useState } from "react";

export default function SupplierRegistrationPage() {
  const [supplierName, setSupplierName] = useState(
    "Thesis Test Supplier"
  );
  const [productCategory, setProductCategory] = useState(
    "Electronics"
  );
  const [availableCapacity, setAvailableCapacity] = useState(
    "100"
  );
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(
    event: React.FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();
    setLoading(true);
    setMessage("");

    try {
      const response = await fetch(
        "/api/supply-chain/suppliers",
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            supplierName,
            productCategory,
            availableCapacity: Number(availableCapacity),
          }),
        }
      );

      const result = await response.json();

      if (response.ok) {
        setMessage(
          "Supplier registered successfully! ID: " +
          result.supplier.id
        );
      } else {
        setMessage(
          "Error " +
          response.status +
          ": " +
          (result.message || "Registration failed")
        );
      }
    } catch {
      setMessage("Unable to connect to the server.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main
      style={{
        maxWidth: 520,
        margin: "80px auto",
        padding: 24,
        fontFamily: "Arial, sans-serif",
      }}
    >
      <h1 style={{ fontSize: 28, marginBottom: 12 }}>
        Supplier Registration
      </h1>

      <p style={{ marginBottom: 24 }}>
        Supply Chain Thesis — Development Portal
      </p>

      <form
        onSubmit={handleSubmit}
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 16,
        }}
      >
        <label>
          Supplier Name
          <input
            style={{ display: "block", width: "100%", padding: 10 }}
            value={supplierName}
            onChange={(e) => setSupplierName(e.target.value)}
            required
            minLength={2}
            maxLength={200}
          />
        </label>

        <label>
          Product Category
          <input
            style={{ display: "block", width: "100%", padding: 10 }}
            value={productCategory}
            onChange={(e) => setProductCategory(e.target.value)}
            required
            minLength={2}
            maxLength={150}
          />
        </label>

        <label>
          Available Capacity
          <input
            style={{ display: "block", width: "100%", padding: 10 }}
            type="number"
            min="0"
            step="1"
            value={availableCapacity}
            onChange={(e) => setAvailableCapacity(e.target.value)}
            required
          />
        </label>

        <button
          type="submit"
          disabled={loading}
          style={{
            padding: 14,
            backgroundColor: "#202820",
            color: "white",
            cursor: loading ? "wait" : "pointer",
          }}
        >
          {loading ? "Registering..." : "Register Supplier"}
        </button>
      </form>

      {message && (
        <p role="status" style={{ marginTop: 24 }}>
          {message}
        </p>
      )}
    </main>
  );
}
