import assert from "node:assert/strict";
import { id } from "ethers";
import { lockSupplierForReputation } from "../src/lib/supplier-reputation.ts";
import { withOrderServer } from "./order-server.mjs";

async function historicalFixture(db) {
  await db.query(`
    INSERT INTO supplier_profiles (participant_id,supplier_name,product_category,completed_batches)
      VALUES (40,'Historical','Test',1);
    INSERT INTO reputation_batches (supplier_id,batch_number,order_count,batch_score,
      previous_reputation,updated_reputation) VALUES (1,1,1,50,50,50);
    INSERT INTO purchase_orders (buyer_id,supplier_id,product_name,quantity,expected_delivery_date,status)
      VALUES (10,1,'Old',1,CURRENT_DATE,'completed');
    INSERT INTO order_performance (order_id,verification_status,delivery_on_time,quality_accepted,
      quantity_accepted,performance_score,verified_at,reputation_batch_id)
      VALUES (1,'verified',true,false,true,50,'2020-01-01Z',1);
  `);
}

await withOrderServer(async ({ db, request, buyer }) => {
  const rows = async sql => (await db.query(sql)).rows;
  const outbox = () => rows("SELECT * FROM procurement_audit_outbox ORDER BY id");
  const state = () => rows(`SELECT current_reputation, completed_batches,
    (SELECT count(*)::int FROM reputation_batches WHERE supplier_id=2) AS batches,
    (SELECT count(*)::int FROM order_performance WHERE reputation_batch_id IS NOT NULL AND id<>1) AS linked
    FROM supplier_profiles WHERE id=2`);
  async function drain(supplier = 2, options) {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL TIME ZONE 'Asia/Dhaka'");
      const processBatches = await lockSupplierForReputation(client, String(supplier), options);
      await processBatches();
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  await db.query(`INSERT INTO supplier_profiles (participant_id,supplier_name,product_category)
    VALUES (20,'Alpha','Test'),(30,'Beta','Test');
    INSERT INTO purchase_orders (buyer_id,supplier_id,product_name,quantity,expected_delivery_date,status)
    SELECT 10, CASE WHEN n=7 THEN 3 ELSE 2 END,'Test',1,CURRENT_DATE,
      CASE WHEN n=4 THEN 'delivered' ELSE 'completed' END FROM generate_series(2,13) n;
    INSERT INTO order_performance (order_id,verification_status,delivery_on_time,quality_accepted,
      quantity_accepted,performance_score,verified_at)
    SELECT id, CASE id WHEN 5 THEN 'pending' WHEN 6 THEN 'disputed' ELSE 'verified' END,
      false,false,false,0,'2025-01-01 06:00:00.123456+06'
    FROM purchase_orders WHERE id IN (2,3,5,6,7) ORDER BY id`);
  await drain();
  assert.deepEqual(await outbox(), []);
  const initial = await state();
  const verify = expected => request(buyer, { action: "verify", orderId: "4",
    deliveryOnTime: true, qualityAccepted: true, quantityAccepted: true },
    expected, "/api/supply-chain/buyer/orders");
  await db.query(`ALTER TABLE procurement_audit_outbox ADD CONSTRAINT test_failure CHECK (false)`);
  await verify(500);
  assert.deepEqual(await state(), initial);
  assert.deepEqual(await outbox(), []);
  assert.deepEqual(await rows("SELECT status FROM purchase_orders WHERE id=4"), [{ status: "delivered" }]);
  assert.deepEqual(await rows("SELECT id FROM order_performance WHERE order_id=4"), []);
  await db.query("ALTER TABLE procurement_audit_outbox DROP CONSTRAINT test_failure");
  await verify(200);
  const first = await outbox();
  assert.equal(first.length, 1);
  const payload = JSON.parse(first[0].canonical_payload);
  assert.deepEqual(payload.records.map(r => r.order_id), ["2","3","4"]);
  assert.equal(payload.records[0].verified_at, "2025-01-01T00:00:00.123456Z");
  assert.equal(payload.batch_score, "33.33");
  assert.equal(payload.updated_reputation, "41.67");
  console.log("PASS incomplete, exclusions, outbox rollback and buyer retry");
  await db.query(`INSERT INTO order_performance (order_id,verification_status,delivery_on_time,
    quality_accepted,quantity_accepted,performance_score,verified_at)
    SELECT id,'verified',true,true,true,100,'2026-01-01Z' FROM purchase_orders WHERE id>=8`);
  const prior = await state();
  const dataset = process.env.PROCUREMENT_DATASET_NAMESPACE;
  for (const invalid of [undefined, "bad namespace"]) {
    if (invalid === undefined) delete process.env.PROCUREMENT_DATASET_NAMESPACE;
    else process.env.PROCUREMENT_DATASET_NAMESPACE = invalid;
    await assert.rejects(drain(), { name: "ZodError" });
    assert.deepEqual(await state(), prior);
  }
  process.env.PROCUREMENT_DATASET_NAMESPACE = dataset;
  await Promise.all([drain(), drain(), drain(3, { k: 1, alpha: 0.25 })]);
  await drain();
  await db.query("UPDATE supplier_profiles SET supplier_name='Changed' WHERE id=2");
  const all = await outbox();
  assert.equal(all.length, 4);
  assert.deepEqual(all[0], first[0]);
  assert.equal(all.filter(r => JSON.parse(r.canonical_payload).supplier_id === "3").length, 1);
  const insert = (batch, key, digest) => db.query(`
    INSERT INTO procurement_audit_outbox
      (reputation_batch_id,dataset_namespace,payload_version,audit_key,canonical_payload,payload_digest)
    VALUES ($1,$2,1,$3,$4,$5)`, [batch, dataset, key, first[0].canonical_payload, digest]);
  const other = id("conflicting content");
  const zero = "0x" + "0".repeat(64);
  await assert.rejects(insert("1", first[0].audit_key, other), { code: "23505" });
  await assert.rejects(insert(first[0].reputation_batch_id, other, other), { code: "23505" });
  await assert.rejects(insert("99999", other, other), { code: "23503" });
  for (const bad of [zero, "0x1234", "0x" + "g".repeat(64)]) {
    await assert.rejects(insert("1", bad, other), { code: "23514" });
    await assert.rejects(insert("1", other, bad), { code: "23514" });
  }
  assert.deepEqual(await outbox(), all);
  assert.equal(new Set(all.map(r => r.audit_key)).size, 4);
  assert.equal(new Set(all.map(r => r.payload_digest)).size, 4);
  for (const row of all) {
    const data = JSON.parse(row.canonical_payload);
    assert.equal(row.status, "pending");
    assert.equal(row.dataset_namespace, dataset);
    assert.equal(row.payload_version, 1);
    assert.equal(row.payload_digest, id(row.canonical_payload));
    assert.equal(row.reputation_batch_id, data.batch_id);
    assert.equal(row.audit_key, id(JSON.stringify(["ProcurementAudit",1,dataset,data.batch_id])));
    if (data.supplier_id === "3") {
      assert.deepEqual(data.parameters, { k: 1, alpha: "0.25" });
      assert.deepEqual(data.records.map(r => r.order_id), ["7"]);
      console.log("SAMPLE", row.canonical_payload, row.audit_key, row.payload_digest);
    } else {
      assert.equal(data.supplier_id, "2");
      assert.deepEqual(data.parameters, { k: 3, alpha: "0.5" });
      assert.ok(data.records.every(r => !["1","5","6","7"].includes(r.order_id)));
    }
  }
  assert.deepEqual(await rows(`SELECT b.id,p.order_id FROM reputation_batches b
    LEFT JOIN procurement_audit_outbox a ON a.reputation_batch_id=b.id
    JOIN order_performance p ON p.reputation_batch_id=b.id WHERE a.id IS NULL`),
    [{ id: "1", order_id: "1" }]);
  console.log("PASS configuration, concurrent backlog, isolation, stored hashes, snapshot and history");
}, historicalFixture);
