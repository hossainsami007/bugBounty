"use client";

export default function SupplyError({ reset }: { reset: () => void }) {
  return <main className="mx-auto p-8" role="alert">
    <h1>Unable to load your workspace</h1>
    <p>We could not confirm your account. Check your connection and retry.</p>
    <button type="button" className="underline" onClick={reset}>Try again</button>
  </main>;
}
