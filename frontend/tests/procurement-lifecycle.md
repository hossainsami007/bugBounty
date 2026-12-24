# Procurement lifecycle and API checks

Apply migration 012 after 011 before deploying the updated routes. Migration 012
adds a unique buyer/request pair, acceptance, supplier delivery and cancellation
times, and dispute details. Historical times and request identities remain null
where the original events were not recorded. Existing verified_at also records
the time of a buyer's dispute resolution when verification closes a dispute.

## Order creation

Send a fresh UUID in the Idempotency-Key header of each intentional POST to
/api/supply-chain/orders. Keep that UUID across retries for the same buyer,
supplier, trimmed product name, integer quantity and expected delivery date.
The first success returns 201. A matching retry returns 200 with the current
order, including a cancellation. A changed valid payload with the same key
returns 409. Missing or malformed keys return 400. The buyer comes from the
authenticated account. A new UUID permits an independent identical purchase.
The form retains an unchanged request identity while mounted. After leaving
the page or losing a response, check the buyer's orders before starting over.

Supplier capacity is the maximum units on one order. Zero disallows positive
quantities. Every new order checks the supplier account and limit again.
Successful orders do not deduct units or reserve inventory.

## Decisions and evidence

The owning buyer can send action cancel with orderId to the buyer orders PATCH
endpoint only while status is created. Supplier acceptance and cancellation
compete for the same row. The assigned supplier accepts, then marks delivery.
The buyer reviews the delivered order against its expected date, quality and
quantity requirements. These are buyer judgments. Timestamps record system
actions. A blockchain digest cannot attest to the physical goods.

Opening a dispute requires reason. Only the owning buyer may close an open
dispute by supplying resolution and all three verification answers together.
Notes are trimmed, limited to 1–1000 characters and shared with the assigned
supplier. Keep private information out of them. A negative answer still
counts as a final verified outcome. Only completed, verified, eligible records
can be batched. Cancellation is terminal and produces no performance record.

From frontend with Docker running and the Next dev server stopped, run
`node tests/procurement-lifecycle.mjs` and `node tests/buyer-orders.mjs`
sequentially. Each uses its own disposable PostgreSQL container. The shared
HTTP helper assigns a new UUID for each independent POST to the order route.
Pass a fixed fifth argument to the helper when testing delivery retries.
