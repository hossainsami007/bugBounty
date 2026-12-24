"use client";
import { useEffect, useState } from "react";

type Supplier = {
  id: string;
  supplier_name: string;
  product_category: string;
  available_capacity: number;
  current_reputation: string;
  completed_batches: number;
};

export function useSuppliers(category: string, quantity: string) {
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

  return { rows, error };
}
