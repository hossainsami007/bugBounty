// Run from frontend. The harness owns the disposable database and HTTP server.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { withOrderServer } from "./order-server.mjs";

await withOrderServer(async ({ db, base, request, session, buyer, alpha, beta, wallet, path }) => {
  const create = "/api/supply-chain/orders";
  const review = "/api/supply-chain/buyer/orders";
  const payload = { supplierId: 1, productName: "Test bolts", quantity: 5, expectedDeliveryDate: "2099-01-01" };
  const order = async (key = randomUUID(), status = 201, data = payload, token = buyer) =>
    (await request(token, data, status, create, key)).order;
  const list = async (token, route) => (await request(token, undefined, 200, route)).orders;
  const cancel = (orderId, status, token = buyer) => request(token, { action: "cancel", orderId }, status, review);
  const race = async calls => {
    const results = await Promise.all(calls.map(async ([token, route, body, key]) => {
      const response = await fetch(base + route, {
        method: route === create ? "POST" : "PATCH",
        headers: { Cookie: "bugbounty_session=" + token, "Content-Type": "application/json",
          ...(key && { "Idempotency-Key": key }) }, body: JSON.stringify(body),
      });
      return { status: response.status, id: (await response.json()).order?.id };
    }));
    return results.sort((a,b) => a.status - b.status);
  };
  await db.query("INSERT INTO participants VALUES (11,$1,1,true,true)", [wallet("other")]);
  const other = await session("11", "other", "company");
  for (const [token, name] of [[alpha, "First"], [beta, "Second"]]) {
    await request(token, { supplierName: name, productCategory: "Parts", availableCapacity: 5 },
      201, "/api/supply-chain/suppliers");
  }
  await order(null, 400);
  await order("invalid", 400);
  for (const quantity of [0, -1, 1.5, 6, 2147483648]) await order(randomUUID(), 400, { ...payload, quantity });
  await db.query("UPDATE supplier_profiles SET available_capacity=0 WHERE id=1");
  await order(randomUUID(), 400, { ...payload, quantity: 1 });
  await db.query("UPDATE supplier_profiles SET available_capacity=5 WHERE id=1");
  await order(randomUUID(), 403, payload, alpha);
  const key = randomUUID();
  const same = await race(Array.from({length: 6}, () => [buyer, create, payload, key]));
  assert.deepEqual(same.map(r => r.status), [200,200,200,200,200,201]);
  const first = same[0].id;
  assert.ok(first && same.every(r => r.id === first));
  assert.equal((await order(key, 200)).id, first);
  for (const patch of [{ productName: "Washers" }, { quantity: 1 }, { supplierId: 2 },
    { expectedDeliveryDate: "2099-02-01" }]) await order(key, 409, { ...payload, ...patch });
  assert.notEqual((await order(key, 201, payload, other)).id, first);
  const independent = await order();
  assert.notEqual(independent.id, first);
  const shared = randomUUID();
  const different = await race([1,2].map(quantity => [buyer, create, { ...payload, quantity }, shared]));
  assert.deepEqual(different.map(r => r.status), [201,409]);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM purchase_orders")).rows[0].n, 4);
  console.log("PASS per-order limits, independent buyers, repeated, parallel and conflicting creation");

  // A failed commit must not consume the key. Force a failure after RETURNING.
  const rollbackKey = randomUUID();
  await db.query(`CREATE FUNCTION reject_insert() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic commit failure'; END $$;
    CREATE CONSTRAINT TRIGGER reject_order AFTER INSERT ON purchase_orders
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_insert()`);
  await order(rollbackKey, 500);
  assert.equal((await db.query("SELECT id FROM purchase_orders WHERE request_id=$1", [rollbackKey])).rowCount, 0);
  await db.query("ALTER TABLE purchase_orders DISABLE TRIGGER reject_order");
  const retried = await order(rollbackKey);
  assert.equal((await order(rollbackKey, 200)).id, retried.id);
  console.log("PASS commit failure rolls back request identity and order together");

  await cancel(first, 404, other);
  await cancel(first, 403, alpha);
  await cancel(first, 401, null);
  await cancel(first, 200);
  await cancel(first, 409);
  await request(alpha, { orderId: first, action: "accept" }, 409);
  assert.equal((await order(key, 200)).status, "cancelled");
  await request(buyer, { orderId: first, action: "verify", deliveryOnTime: true,
    qualityAccepted: true, quantityAccepted: true }, 409, review);
  const cancelled = (await list(alpha, path)).find(o => o.id === first);
  assert.ok(cancelled.cancelled_at && !cancelled.accepted_at);
  for (let i = 0; i < 4; i++) {
    const { id: orderId } = await order();
    const outcomes = await race([[buyer, review, { orderId, action: "cancel" }],
      [alpha, path, { orderId, action: "accept" }]]);
    assert.deepEqual(outcomes.map(r => r.status), [200,409]);
    const state = (await db.query("SELECT * FROM purchase_orders WHERE id=$1", [orderId])).rows[0];
    assert.ok(state.status === "accepted" ? state.accepted_at && !state.cancelled_at :
      state.status === "cancelled" && state.cancelled_at && !state.accepted_at);
  }
  console.log("PASS cancellation ownership, replay after cancellation and competing supplier acceptance");

  const verify = { action: "verify", deliveryOnTime: false, qualityAccepted: true, quantityAccepted: true };
  const deliver = async orderId => {
    await request(alpha, { orderId, action: "accept" }, 200);
    await cancel(orderId, 409);
    await request(alpha, { orderId, action: "deliver" }, 200);
    await cancel(orderId, 409);
  };
  const target = independent.id;
  await deliver(target);
  const dispute = { action: "dispute", orderId: target, reason: "Missing items" };
  await request(buyer, { ...dispute, reason: " " }, 400, review);
  await request(buyer, dispute, 200, review);
  await request(buyer, { ...verify, orderId: target }, 409, review);
  for (const [token, route] of [[alpha,path],[buyer,review]]) {
    const item = (await list(token,route)).find(o => o.id === target);
    assert.equal(item.dispute_reason, dispute.reason);
    assert.ok(item.accepted_at && item.delivered_at && item.disputed_at && !item.verified_at);
  }
  assert.deepEqual(await list(beta,path), []);
  assert.ok(!(await list(other,review)).some(o => o.id === target));
  const resolve = { ...verify, orderId: target, resolution: "Balance received late" };
  await request(other, resolve, 404, review);
  await request(alpha, resolve, 403, review);
  for (let i = 0; i < 2; i++) {
    const { id: orderId } = await order();
    await deliver(orderId);
    await request(buyer, { ...verify, orderId }, 200, review);
  }
  assert.equal((await db.query("SELECT * FROM reputation_batches")).rowCount, 0);
  assert.equal((await db.query("SELECT * FROM order_performance WHERE reputation_batch_id IS NOT NULL")).rowCount, 0);
  const decisions = await race([[buyer,review,resolve],[buyer,review,resolve]]);
  assert.deepEqual(decisions.map(r => r.status), [200,409]);
  await cancel(target, 409);
  for (const [token, route] of [[alpha,path],[buyer,review]]) {
    const item = (await list(token,route)).find(o => o.id === target);
    assert.equal(item.dispute_reason, dispute.reason);
    assert.equal(item.resolution_note, resolve.resolution);
    assert.ok(item.verified_at && item.disputed_at && !item.delivery_on_time);
  }
  assert.equal((await db.query("SELECT * FROM reputation_batches")).rowCount, 1);
  assert.equal((await db.query("SELECT * FROM procurement_audit_outbox")).rowCount, 1);
  const scores = (await db.query(`SELECT o.status,p.reputation_batch_id FROM purchase_orders o
    JOIN order_performance p ON p.order_id=o.id`)).rows;
  assert.equal(scores.length, 3);
  assert.ok(scores.every(r => r.status === "completed" && r.reputation_batch_id === "1"));
  console.log("PASS dispute visibility, restricted resolution, timestamps and exactly three verified orders in one batch");
});
