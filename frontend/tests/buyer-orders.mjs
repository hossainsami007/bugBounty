// Run from frontend with Docker available and the Next dev server stopped.
import assert from "node:assert/strict";
import { withOrderServer } from "./order-server.mjs";

await withOrderServer(async ({ db, base, session, request, buyer, alpha, beta, wallet }) => {
  const path = "/api/supply-chain/buyer/orders";
  const review = (body, expected = 200, token = buyer) => request(token, body, expected, path);
  const list = async token => (await review(undefined, 200, token)).orders;
  const state = async id => (await db.query(
    `SELECT o.status, p.* FROM purchase_orders o
     LEFT JOIN order_performance p ON p.order_id = o.id WHERE o.id = $1`, [id]
  )).rows[0];
  const profile = async () => (await db.query(
    "SELECT current_reputation, completed_batches FROM supplier_profiles WHERE id = 1"
  )).rows[0];
  await db.query(`INSERT INTO participants VALUES
    (11,$1,1,true,true),(12,$2,1,false,true),(13,$3,1,true,false)`, ["other", "inactive", "pending"].map(wallet));
  const other = await session("11", "other", "company");
  assert.deepEqual(await list(buyer), []);
  await request(alpha, {
    supplierName: "Test supplier", productCategory: "Test", availableCapacity: 100,
  }, 201, "/api/supply-chain/suppliers");
  const before = await profile();
  const create = async (token = buyer) => (await request(token, {
    supplierId: 1, productName: "Test product", quantity: 2, expectedDeliveryDate: "2099-01-01",
  }, 201, "/api/supply-chain/orders")).order.id;
  const first = await create();
  const second = await create(other);
  assert.deepEqual((await list(buyer)).map(o => o.id), [first]);
  assert.deepEqual((await list(other)).map(o => o.id), [second]);
  assert.equal((await list(buyer))[0].verification_status, "pending");
  console.log("PASS empty list and buyer isolation");

  const verify = (orderId, bits = 7) => ({
    orderId, action: "verify", deliveryOnTime: !!(bits & 4),
    qualityAccepted: !!(bits & 2), quantityAccepted: !!(bits & 1),
  });
  const dispute = { orderId: first, action: "dispute", reason: "Short shipment" };
  for (const action of ["accept", "deliver"]) {
    await review(verify(first), 409);
    await review(dispute, 409);
    await request(alpha, { orderId: first, action }, 200);
  }
  await db.query("UPDATE purchase_orders SET status = 'cancelled' WHERE id = $1", [second]);
  await review(verify(second), 409, other);
  await review({ ...dispute, orderId: second }, 409, other);
  for (const [token, status] of [
    [null, 401], ["invalid", 401], [await session("10", "buyer", "company", -1), 401],
    [alpha, 403], [beta, 403], [await session("20", "alpha", "company"), 403],
    [await session("10", "wrong", "company"), 403],
    [await session("12", "inactive", "company"), 403],
    [await session("13", "pending", "company"), 403],
  ]) {
    for (const body of [undefined, verify(first), dispute]) await review(body, status, token);
  }
  assert.deepEqual(await review(verify(first), 404, other), await review(verify("999"), 404, other));
  await review(dispute, 404, other);
  for (const body of [
    verify("9223372036854775808"), { ...verify(first), buyerId: "11" },
    { ...verify(first), performanceScore: 100 }, { ...verify(first), quantityAccepted: 1 },
    { ...dispute, action: "verify" }, { ...dispute, deliveryOnTime: true },
  ]) await review(body, 400);
  assert.equal((await state(first)).id, null);
  console.log("PASS access, invalid decisions and premature or cancelled transitions");

  await db.query("INSERT INTO order_performance (order_id) VALUES ($1)", [first]);
  const pending = await state(first);
  assert.equal(pending.verification_status, "pending");
  await review(dispute);
  const disputed = await state(first);
  assert.equal(disputed.status, "delivered");
  assert.equal(disputed.verification_status, "disputed");
  for (const record of [pending, disputed]) {
    for (const key of ["performance_score", "verified_at", "reputation_batch_id",
      "delivery_on_time", "quantity_accepted", "quality_accepted"]) assert.equal(record[key], null);
  }
  await review(dispute, 409);
  await review(verify(first), 404, other);
  assert.equal((await list(buyer))[0].verification_status, "disputed");
  // Fail the second write in the disposable database to prove the first rolls back.
  await db.query(`CREATE FUNCTION reject_completion() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic completion failure'; END $$;
    CREATE TRIGGER fail_once BEFORE UPDATE ON purchase_orders FOR EACH ROW
    WHEN (OLD.id = 1 AND NEW.status = 'completed') EXECUTE FUNCTION reject_completion()`);
  await review(verify(first), 409);
  await review({ ...verify(first), resolution: "Replacement delivered" }, 500);
  assert.deepEqual(await state(first), disputed);
  await db.query("ALTER TABLE purchase_orders DISABLE TRIGGER fail_once");
  await review({ ...verify(first, 5), resolution: "Replacement delivered" });
  const resolved = await state(first);
  assert.equal(resolved.id, pending.id);
  assert.equal(resolved.verification_status, "verified");
  assert.equal(resolved.status, "completed");
  assert.equal(resolved.performance_score, "66.67");
  await review(verify(first), 409);
  await review(dispute, 409);
  assert.deepEqual(await state(first), resolved);
  console.log("PASS pending, dispute, forced rollback, resolution and duplicate protection");

  const deliver = async () => {
    const orderId = await create();
    for (const action of ["accept", "deliver"]) await request(alpha, { orderId, action }, 200);
    return orderId;
  };
  const scores = ["0.00", "33.33", "33.33", "66.67", "33.33", "66.67", "66.67", "100.00"];
  for (const [bits, expected] of scores.entries()) {
    const id = await deliver();
    const input = verify(id, bits);
    const { order } = await review(input);
    const row = await state(id);
    assert.equal(row.status, "completed");
    assert.equal(row.verification_status, "verified");
    assert.equal(row.performance_score, expected);
    assert.equal(order.performance_score, expected);
    assert.equal(row.verified_at.toISOString(), order.verified_at);
    assert.deepEqual([row.delivery_on_time, row.quality_accepted, row.quantity_accepted],
      [input.deliveryOnTime, input.qualityAccepted, input.quantityAccepted]);
    assert.equal((await list(buyer)).find(o => o.id === id).performance_score, expected);
  }
  console.log("PASS all eight indicator combinations, timestamps and persisted scores");

  const id = await deliver();
  const race = await Promise.all([0, 7].map(bits => fetch(base + path, {
    method: "PATCH", body: JSON.stringify(verify(id, bits)),
    headers: { Cookie: "bugbounty_session=" + buyer, "Content-Type": "application/json" },
  })));
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  const winner = await race.find(r => r.ok).json();
  assert.equal((await state(id)).performance_score, winner.order.performance_score);
  assert.equal((await state(id)).status, "completed");
  assert.equal((await db.query("SELECT id FROM order_performance WHERE order_id=$1", [id])).rowCount, 1);
  // Nine prior verifications fill three batches. The race winner starts the next.
  assert.deepEqual(before, { current_reputation: "50.00", completed_batches: 0 });
  assert.deepEqual(await profile(), { current_reputation: "60.42", completed_batches: 3 });
  assert.equal((await state(id)).reputation_batch_id, null);
  assert.equal((await db.query("SELECT id FROM reputation_batches")).rowCount, 3);
  assert.equal((await db.query("SELECT id FROM order_performance WHERE reputation_batch_id IS NOT NULL")).rowCount, 9);
  console.log("PASS one concurrent winner, three prior batches and one unbatched winner");
  const page = await fetch(base + "/supply-chain/buyer/orders", { headers: { Cookie: "bugbounty_session=" + buyer } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Refresh orders/);
  console.log("PASS buyer page renders");
});
