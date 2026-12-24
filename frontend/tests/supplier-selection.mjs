// From frontend, with Docker running and the Next development server stopped.
import assert from "node:assert/strict";
import { withOrderServer } from "./order-server.mjs";

await withOrderServer(async ({ db, base, session, request, buyer, alpha, beta }) => {
  const url = "/api/supply-chain/buyer/suppliers";
  const list = async (query = "") => (await request(buyer, undefined, 200, url + query)).suppliers;
  const names = async query => (await list(query)).map(row => row.supplier_name);
  const headers = { Cookie: "bugbounty_session=" + buyer };
  assert.deepEqual(await list(), []);
  for (const [token, status] of [
    [null, 401], ["invalid", 401], [await session("10", "buyer", "company", -1), 401],
    [alpha, 403], [beta, 403], [await session("10", "buyer", "admin"), 403],
    [await session("20", "alpha", "company"), 403], [await session("10", "wrong", "company"), 403],
    [await session("999", "missing", "company"), 403],
  ]) await request(token, undefined, status, url);
  for (const flags of [[false, true], [true, false], [true, true]]) {
    await db.query("UPDATE participants SET active=$1, verified=$2 WHERE id=10", flags);
    if (!flags.every(Boolean)) await request(buyer, undefined, 403, url);
  }
  console.log("PASS buyer, empty registry, session, role, wallet and account checks");

  for (const [token, supplierName, availableCapacity] of [[alpha, "Alpha", 10], [beta, "Beta", 20]]) {
    await request(token, { supplierName, productCategory: "Parts", availableCapacity },
      201, "/api/supply-chain/suppliers");
  }
  // Gamma (40) has no profile. Only the two boundary scores are seeded for eligible suppliers.
  await db.query(`
    INSERT INTO participants VALUES (50,'High',2,true,true),(60,'Low',2,true,true),
      (70,'Inactive',2,false,true),(80,'Unverified',2,true,false),(90,'Other',1,true,true);
    INSERT INTO supplier_profiles(participant_id,supplier_name,product_category,available_capacity,current_reputation)
    VALUES (50,'High','Tools',30,100),(60,'Low','Tools',0,0),
      (70,'Inactive','Parts',80,99),(80,'Unverified','Parts',90,99),(90,'Other','Parts',100,99)
  `);
  const summary = rows => rows.map(s => [s.id, s.supplier_name, s.current_reputation, s.completed_batches]);
  const initial = await list();
  assert.deepEqual(summary(initial), [
    ["3", "High", "100.00", 0], ["1", "Alpha", "50.00", 0],
    ["2", "Beta", "50.00", 0], ["4", "Low", "0.00", 0],
  ]);
  for (const row of initial) assert.deepEqual(Object.keys(row).sort(),
    ["available_capacity", "completed_batches", "current_reputation", "id", "product_category", "supplier_name"]);
  console.log("PASS initial ranking", JSON.stringify(summary(initial)));
  assert.deepEqual(await names("?category=%20pARTs%20"), ["Alpha", "Beta"]);
  assert.deepEqual(await names("?quantity=20"), ["High", "Beta"]);
  assert.deepEqual(await names("?category=Parts&quantity=11"), ["Beta"]);
  assert.deepEqual(await names("?category=Missing"), []);
  assert.deepEqual(await names("?quantity=2147483647"), []);
  for (const query of ["quantity=", "quantity=0", "quantity=-1", "quantity=1.2", "quantity=1e2",
    "quantity=2147483648", "quantity=2&quantity=3", "category=", "category=%20", "category=x",
    "category=" + "a".repeat(151), "category=AA&category=BB", "category=%00ab", "current_reputation=99"]) {
    await request(buyer, undefined, 400, url + "?" + query);
  }
  for (const method of ["PATCH", "POST", "PUT", "DELETE"]) {
    const response = await fetch(base + url, { headers, method, body: JSON.stringify({ id: 2, current_reputation: 99 }) });
    assert.equal(response.status, 405);
  }
  assert.match((await fetch(base + url, { headers })).headers.get("cache-control"), /no-store/);
  assert.deepEqual(await list(), initial);
  console.log("PASS filters, invalid inputs, empty matches, no-store and write rejection");

  const selected = initial[2];
  const create = status => request(buyer, {
    supplierId: Number(selected.id), quantity: 20, productName: "Test parts", expectedDeliveryDate: "2099-01-01",
  }, status, "/api/supply-chain/orders");
  await db.query("UPDATE participants SET verified=false WHERE id=30");
  await create(400);
  await db.query("UPDATE participants SET verified=true WHERE id=30");
  await db.query("UPDATE supplier_profiles SET available_capacity=19 WHERE id=2");
  await create(400);
  assert.equal((await db.query("SELECT id FROM purchase_orders")).rowCount, 0);
  await db.query("UPDATE supplier_profiles SET available_capacity=20 WHERE id=2");
  console.log("PASS stale eligibility and capacity rejected without creating orders");

  for (let i = 0; i < 3; i++) {
    const { order } = await create(201);
    assert.equal(order.supplier_id, selected.id);
    for (const action of ["accept", "deliver"]) await request(beta, { orderId: order.id, action }, 200);
    await request(buyer, { orderId: order.id, action: "verify", deliveryOnTime: true,
      qualityAccepted: true, quantityAccepted: true }, 200, "/api/supply-chain/buyer/orders");
    if (i < 2) assert.deepEqual(await list(), initial);
  }
  const after = await list();
  assert.deepEqual(summary(after), [
    ["3", "High", "100.00", 0], ["2", "Beta", "75.00", 1],
    ["1", "Alpha", "50.00", 0], ["4", "Low", "0.00", 0],
  ]);
  assert.equal(after[1].available_capacity, 20);
  assert.deepEqual((await db.query("SELECT order_count,batch_score FROM reputation_batches WHERE supplier_id=2")).rows,
    [{ order_count: 3, batch_score: "100.00" }]);
  console.log("PASS three API procurements, Phase 6 batch and updated ranking", JSON.stringify(summary(after)));

  const page = base + "/supply-chain/buyer/orders/create";
  const response = await fetch(page, { headers, cache: "no-store" });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Choose a supplier/);
  assert.match(html, /Product category/);
  assert.match(html, /Refresh/);
  assert.doesNotMatch(html, /Supplier ID \*/);
  const guest = await fetch(page, { redirect: "manual" });
  const pageHtml = await guest.text();
  const target = guest.headers.get("location") ?? pageHtml.match(/http-equiv="refresh" content="[^"]*?url=([^"]+)"/i)?.[1];
  assert.ok(target && new URL(target, base).searchParams.get("access") === "required");
  assert.doesNotMatch(pageHtml, /VERIFIED BUYER|THESIS TEST BUYER/);
  assert.match(await (await fetch(base + "/?access=required")).text(), /Sign in with an active, verified buyer/);
  console.log("PASS buyer selection page HTTP rendering and signed-out notice");
});
