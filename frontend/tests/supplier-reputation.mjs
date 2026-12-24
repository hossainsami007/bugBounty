// Run from frontend with Node 24+, Docker and no other Next dev server.
import assert from "node:assert/strict";
import { lockSupplierForReputation } from "../src/lib/supplier-reputation.ts";
import { withOrderServer } from "./order-server.mjs";

await withOrderServer(async ({ db, base, session, request, buyer, alpha, beta }) => {
  const url = "/api/supply-chain/supplier/reputation";
  const read = (token = alpha) => request(token, undefined, 200, url);
  const verify = (orderId, expected = 200) => request(buyer, {
    action: "verify", orderId, deliveryOnTime: true, qualityAccepted: true, quantityAccepted: true,
  }, expected, "/api/supply-chain/buyer/orders");
  async function drain(supplier, config) {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const processBatches = await lockSupplierForReputation(client, supplier, config);
      await processBatches();
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  async function order(supplier = 1, status = "delivered") {
    return (await db.query(`INSERT INTO purchase_orders
      (buyer_id,supplier_id,product_name,quantity,expected_delivery_date,status)
      VALUES (10,$1,'Synthetic',1,CURRENT_DATE,$2) RETURNING id`, [supplier, status])).rows[0].id;
  }
  async function seed(score, supplier = 1, date = "2020-01-01", decision = "verified", status = "completed") {
    const id = await order(supplier, status);
    await db.query(`INSERT INTO order_performance
      (order_id,verification_status,performance_score,verified_at,delivery_on_time,quality_accepted,quantity_accepted)
      VALUES ($1,$2,$3,$4,true,true,true)`, [id, decision, score, date]);
    return id;
  }
  const membership = async () => (await db.query(`
    SELECT b.batch_number, array_agg(p.order_id ORDER BY p.verified_at,p.id) AS orders
    FROM reputation_batches b JOIN order_performance p ON p.reputation_batch_id=b.id
    WHERE b.supplier_id=1 GROUP BY b.batch_number ORDER BY b.batch_number
  `)).rows.map(row => row.orders);

  await db.query(`INSERT INTO supplier_profiles (participant_id,supplier_name,product_category)
    VALUES (20,'Alpha','Test'),(30,'Beta','Test')`);
  const initial = { success: true, current_reputation: "50.00", completed_batches: 0,
    eligible_unbatched: 0, history: [] };
  assert.deepEqual(await read(), initial);
  for (const [token, code] of [
    [null, 401], ["invalid", 401], [await session("20", "alpha", "tester", -1), 401],
    [buyer, 403], [await session("20", "beta"), 403], [await session("40", "gamma"), 403],
    [await session("10", "buyer"), 403],
  ]) await request(token, undefined, code, url);
  for (const flags of ["active=false", "active=true, verified=false"]) {
    await db.query("UPDATE participants SET " + flags + " WHERE id=20");
    await request(alpha, undefined, 403, url);
  }
  await db.query("UPDATE participants SET verified=true WHERE id=20");
  const headers = { Cookie: "bugbounty_session=" + alpha };
  assert.equal((await fetch(base + url, { headers, method: "PATCH" })).status, 405);
  assert.match((await fetch(base + url, { headers })).headers.get("cache-control"), /no-store/);
  console.log("PASS initial 50, read-only access, session and profile checks");

  for (const k of [0, -1, 1.5, NaN, Infinity, 2 ** 31]) {
    await assert.rejects(drain(1, { k, alpha: 0.5 }), RangeError);
  }
  for (const weight of [0, 1, -1, 1.1, NaN, Infinity]) {
    await assert.rejects(drain(1, { k: 1, alpha: weight }), RangeError);
  }
  for (const decision of ["pending", "disputed"]) await seed(100, 1, "2010-01-01", decision);
  for (const status of ["created", "accepted", "delivered", "cancelled"]) {
    await seed(100, 1, "2010-01-01", "verified", status);
  }
  await seed(100, 1, "infinity");
  await seed(0, 2);
  const first = await seed(0);
  const second = await seed(33.33);
  await drain(1);
  assert.deepEqual(await read(), { ...initial, eligible_unbatched: 2 });
  console.log("PASS invalid parameters, eligibility exclusions and incomplete batch");

  const third = await order();
  await db.query(`CREATE FUNCTION reject_update() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic reputation failure'; END $$;
    CREATE TRIGGER fail_profile AFTER UPDATE ON supplier_profiles
    FOR EACH ROW EXECUTE FUNCTION reject_update()`);
  await verify(third, 500);
  assert.deepEqual(await read(), { ...initial, eligible_unbatched: 2 });
  assert.equal((await db.query("SELECT status FROM purchase_orders WHERE id=$1", [third])).rows[0].status, "delivered");
  assert.equal((await db.query("SELECT id FROM order_performance WHERE order_id=$1 OR reputation_batch_id IS NOT NULL", [third])).rowCount, 0);
  await db.query("ALTER TABLE supplier_profiles DISABLE TRIGGER fail_profile");
  await verify(third);
  await verify(third, 409);
  const one = await read();
  assert.equal(one.current_reputation, "47.22");
  assert.equal(one.completed_batches, 1);
  assert.equal(one.eligible_unbatched, 0);
  assert.deepEqual(await membership(), [[first, second, third]]);
  console.log("PASS rollback, retry and exact threshold");

  const late = await seed(100, 1, "2022-01-01");
  const ids = [];
  for (const score of [0, 0, 0, 100, 100, 100]) ids.push(await seed(score));
  await Promise.all([drain(1), drain(1)]);
  const three = await read();
  assert.deepEqual(three.history.map(b => [b.batch_number, b.order_count, b.batch_score,
    b.previous_reputation, b.updated_reputation]), [
    [3, 3, "100.00", "23.61", "61.81"], [2, 3, "0.00", "47.22", "23.61"],
    [1, 3, "44.44", "50.00", "47.22"],
  ]);
  assert.equal(three.completed_batches, 3);
  assert.equal(three.eligible_unbatched, 1);
  assert.deepEqual(await membership(), [[first, second, third], ids.slice(0, 3), ids.slice(3)]);
  assert.deepEqual(await request(beta, undefined, 200, url + "?supplierId=1"),
    { ...initial, eligible_unbatched: 1 });
  console.log("PASS deterministic backlog, isolation, duplicate prevention", JSON.stringify(three.history));

  const concurrent = [];
  for (let i = 0; i < 5; i++) concurrent.push(await order());
  await Promise.all([drain(1), ...concurrent.map(id => verify(id)), drain(1)]);
  await drain(1);
  const five = await read();
  assert.equal(five.completed_batches, 5);
  assert.equal(five.current_reputation, "90.46");
  assert.equal(five.eligible_unbatched, 0);
  const groups = await membership();
  assert.equal(groups[3][0], late);
  assert.deepEqual(groups.slice(3).flat().sort(), [late, ...concurrent].sort());
  assert.deepEqual(five.history.slice(2), three.history);
  assert.equal((await db.query(`SELECT p.id FROM order_performance p
    JOIN purchase_orders o ON o.id=p.order_id
    JOIN reputation_batches b ON b.id=p.reputation_batch_id
    WHERE b.supplier_id <> o.supplier_id`)).rowCount, 0);
  console.log("PASS concurrent processors and verifications", five.current_reputation);

  await drain(2, { k: 1, alpha: 0.25 });
  assert.equal((await read(beta)).current_reputation, "12.50");
  for (const score of [0, 100]) {
    await db.query("UPDATE supplier_profiles SET current_reputation=$1 WHERE id=2", [score]);
    await seed(score, 2);
    await drain(2, { k: 1, alpha: 0.5 });
    const profile = await read(beta);
    assert.equal(profile.current_reputation, score.toFixed(2));
    assert.equal(profile.history[0].order_count, 1);
  }
  assert.deepEqual(await read(), five);
  console.log("PASS k=1, custom alpha and both reputation boundaries");
  const page = await fetch(base + "/supply-chain/supplier/orders", { headers });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Supplier reputation/);
  console.log("PASS supplier page renders");
});
