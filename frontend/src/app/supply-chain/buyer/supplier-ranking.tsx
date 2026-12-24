"use client";

import Link from "next/link";
import { useSuppliers } from "./use-suppliers";

export default function SupplierRanking() {
  const { rows, error } = useSuppliers("", "1");
  return <section className="registration-card" aria-label="Supplier discovery">
    <h2 className="text-xl font-semibold">Supplier ranking</h2>
    <p className="my-3 text-sm">Highest reputations among suppliers able to accept at least one unit.</p>
    {error && <p role="alert">{error} Use Refresh orders to retry.</p>}
    {!error && !rows && <p role="status">Loading suppliers…</p>}
    {rows?.length === 0 && <p>No verified suppliers with positive capacity yet.</p>}
    <ol className="divide-y">
      {rows?.slice(0, 5).map((supplier, index) =>
        <li key={supplier.id} className="flex flex-wrap justify-between gap-3 py-3">
          <div><strong>#{index + 1} · {supplier.supplier_name}</strong>
            <p className="text-sm">{supplier.product_category} · Up to {supplier.available_capacity} units per order</p>
            <p className="text-sm">{supplier.completed_batches} completed batches</p>
          </div>
          <span>{supplier.current_reputation} / 100</span>
        </li>)}
    </ol>
    <Link className="inline-block mt-4 underline" href="/supply-chain/buyer/orders/create">
      Filter suppliers and create an order →
    </Link>
  </section>;
}
