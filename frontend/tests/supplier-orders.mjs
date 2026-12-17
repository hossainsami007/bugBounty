import assert from "node:assert/strict";
import { withOrderServer } from "./order-server.mjs";

await withOrderServer(async ({ db, base, path, session, request, buyer, alpha, beta }) => {
  for (const token of [alpha, beta]) {
    await request(token, {
      supplierName: "Test supplier", productCategory: "Test", availableCapacity: 10,
    }, 201, "/api/supply-chain/suppliers");
    assert.deepEqual((await request(token, undefined, 200)).orders, []);
  }
  for (const supplierId of [1, 2]) {
    await request(buyer, {
      supplierId, productName: "Test product", quantity: 2,
      expectedDeliveryDate: "2099-01-01",
    }, 201, "/api/supply-chain/orders");
  }
  const list = async token => (await request(token, undefined, 200)).orders;
  assert.deepEqual((await list(alpha)).map(o => o.id), ["1"]);
  assert.deepEqual((await list(beta)).map(o => o.id), ["2"]);
  console.log("PASS registration, empty lists, buyer creation, supplier isolation");

  const accept = { orderId: "1", action: "accept" };
  const deliver = { orderId: "1", action: "deliver" };
  for (const [token, status] of [
    [null, 401], ["invalid", 401], [await session("20", "alpha", "tester", -1), 401],
    [buyer, 403], [await session("20", "beta"), 403],
    [await session("40", "gamma"), 403], [await session("10", "buyer"), 403],
  ]) {
    await request(token, undefined, status);
    await request(token, accept, status);
  }
  for (const flags of ["active = false", "active = true, verified = false"]) {
    await db.query("UPDATE participants SET " + flags + " WHERE id = 20");
    await request(alpha, undefined, 403);
    await request(alpha, accept, 403);
  }
  await db.query("UPDATE participants SET verified = true WHERE id = 20");
  assert.deepEqual(await request(beta, accept, 404),
    await request(beta, { ...accept, orderId: "999" }, 404));
  await request(alpha, { ...accept, supplierId: 2 }, 400);
  await request(alpha, { ...accept, orderId: "9223372036854775808" }, 400);
  await request(alpha, deliver, 409);
  assert.equal((await list(alpha))[0].status, "created");
  console.log("PASS session, eligibility, ownership, input and skipped-step checks");

  for (const [body, status] of [[accept, "accepted"], [deliver, "delivered"]]) {
    await request(beta, body, 404);
    const race = await Promise.all([1, 2].map(() => fetch(base + path, {
      method: "PATCH",
      headers: { Cookie: "bugbounty_session=" + alpha, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })));
    assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
    assert.equal((await race.find(r => r.ok).json()).order.status, status);
    await request(alpha, body, 409);
    assert.equal((await list(alpha))[0].status, status);
    console.log("PASS", status, "with one concurrent winner and duplicate rejection");
  }
  await request(alpha, accept, 409);
  await request(alpha, { ...accept, action: "complete" }, 400);
  await request(alpha, { ...deliver, status: "completed" }, 400);
  assert.equal((await list(alpha))[0].status, "delivered");
  assert.equal((await list(beta))[0].status, "created");
  console.log("PASS completion blocked and other supplier unchanged");
  for (const status of ["completed", "cancelled"]) {
    await db.query("UPDATE purchase_orders SET status = $1 WHERE id = 1", [status]);
    await request(alpha, accept, 409);
    await request(alpha, deliver, 409);
    assert.equal((await list(alpha))[0].status, status);
  }
  console.log("PASS completed and cancelled fixtures remain read-only");
});
