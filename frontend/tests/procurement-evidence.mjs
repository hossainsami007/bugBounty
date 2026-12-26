// From frontend. PostgreSQL fixtures and receipt fields are synthetic. No RPC.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { id, keccak256, toUtf8Bytes } from "ethers";
import { enqueueBatch } from "../src/lib/procurement-audit.ts";
import { withOrderServer } from "./order-server.mjs";

// Exercise the real dashboard components with authorized HTTP responses.
const require = createRequire(import.meta.url);
const service = require("ts-node").register({ skipProject: true, transpileOnly: true, compilerOptions: {
  module: "commonjs", target: "es2020", jsx: "react-jsx", esModuleInterop: true,
} });
const { default: Panel, EvidenceSummary } = require("../src/app/supply-chain/audit-evidence.tsx");
service.enabled(false);
const summary = record => renderToStaticMarkup(createElement(EvidenceSummary, { record }));
for (const role of ["buyer", "supplier"]) {
  const html = renderToStaticMarkup(createElement(Panel, { role, id: "1" }));
  assert.match(html, /Inspect blockchain audit evidence/);
  assert.doesNotMatch(html, /0x[a-f0-9]{64}/i);
}

await withOrderServer(async ({ db, base, buyer, alpha, beta, session, wallet, request }) => {
  await db.query(readFileSync("../database/migrations/010_procurement_audit_submission.sql", "utf8"));
  await db.query("INSERT INTO participants VALUES (11,$1,1,true,true)", [wallet("other")]);
  const other = await session("11", "other", "company");
  await db.query(`
    INSERT INTO supplier_profiles (participant_id,supplier_name,product_category)
    VALUES (20,'Alpha','Parts'),(30,'Beta','Parts');
    INSERT INTO reputation_batches (supplier_id,batch_number,order_count,batch_score,previous_reputation,updated_reputation)
    VALUES (1,1,3,100,50,75),(1,2,1,100,75,87.5),(2,1,1,100,50,75);
    INSERT INTO purchase_orders (id,buyer_id,supplier_id,product_name,quantity,expected_delivery_date,status)
    SELECT n, CASE WHEN n IN (917331,917332) THEN 11 ELSE 10 END, CASE WHEN n=5 THEN 2 ELSE 1 END,
       CASE WHEN n=917331 THEN 'PRIVATE OTHER PURCHASE' ELSE 'Parts' END,1,CURRENT_DATE,
       CASE WHEN n=6 THEN 'created' WHEN n=7 THEN 'cancelled' ELSE 'completed' END
    FROM unnest(ARRAY[1,917331,917332,3,4,5,6,7]) n;
    INSERT INTO order_performance (order_id,verification_status,delivery_on_time,quality_accepted,
       quantity_accepted,performance_score,verified_at,reputation_batch_id)
    SELECT id,'verified',true,true,true,100,'2026-03-01 04:00:00.123456+04',
       CASE WHEN id=3 THEN 2 WHEN id=4 THEN NULL WHEN id=5 THEN 3 ELSE 1 END
    FROM purchase_orders WHERE status='completed' ORDER BY id;
  `);
  const client = await db.connect();
  try {
    await enqueueBatch(client, "1", 3, "0.50");
    await enqueueBatch(client, "3", 1, "0.5");
  } finally { client.release(); }
  const path = "/api/supply-chain/audit/";
  async function read(token, target, expected = 200, download = false) {
    const response = await fetch(base + path + target + (download ? "?download=1" : ""), {
      redirect: "manual", headers: token ? { Cookie: "bugbounty_session=" + token } : {},
    });
    assert.equal(response.status, expected, target + " returned " + response.status);
    assert.match(response.headers.get("cache-control"), /no-store/);
    const raw = await response.text();
    assert.ok(!/canonical_payload|signed_transaction|dataset_namespace|synthetic-test-v1|PRIVATE OTHER PURCHASE|synthetic-secret|order_id|performance_score|error_code|postgres:\/\/|auth_session_secret|private_key|wallet_address|verified_at|credentials/i.test(raw));
    if (token === buyer || token === alpha) assert.ok(!raw.includes("917331") && !raw.includes("917332"));
    if (expected !== 200) {
      assert.equal(response.headers.get("content-disposition"), null);
      assert.ok(!raw.includes("recordedDigest"));
      return;
    }
    const body = JSON.parse(raw);
    if (download) assert.match(response.headers.get("content-disposition"), /^attachment;.*\.json"/);
    const record = download ? body : body.evidence;
    assert.equal(record.liveVerification, "not_performed");
    return record;
  }
  for (const download of [false,true]) {
    for (const [token, target, code] of [
      [null,"buyer/1",401], ["invalid","supplier/1",401], [other,"buyer/1",404],
      [buyer,"buyer/917331",404], [beta,"supplier/1",404], [alpha,"supplier/3",404],
      [alpha,"buyer/1",403], [buyer,"supplier/1",403], [buyer,"buyer/0",400],
      [buyer,"buyer/9223372036854775808",400], [buyer,"buyer/999",404],
      [await session("10","other","company"),"buyer/1",403],
      [await session("20","alpha","tester",null),"supplier/1",401],
      [await session("20","alpha","tester",-1),"supplier/1",401],
    ]) await read(token, target, code, download);
    for (const [token, participant, target] of [[buyer,10,"buyer/1"],[alpha,20,"supplier/1"]]) {
      for (const [active, verified] of [[false,true],[true,false]]) {
        await db.query("UPDATE participants SET active=$1, verified=$2 WHERE id=$3",[active,verified,participant]);
        await read(token, target, 403, download);
      }
      await db.query("UPDATE participants SET active=true,verified=true WHERE id=$1",[participant]);
    }
  }
  const reputation = await request(alpha, undefined, 200, "/api/supply-chain/supplier/reputation");
  assert.deepEqual(reputation.history.map(h => h.batch_id), ["2","1"]);
  assert.equal((await read(buyer,"buyer/3")).state, "missing_record");
  assert.equal((await read(alpha,"supplier/2")).snapshot, null);
  assert.equal((await read(buyer,"buyer/4")).state, "awaiting_batch");
  assert.equal((await read(buyer,"buyer/6")).state, "awaiting_verification");
  assert.equal((await read(buyer,"buyer/7")).state, "cancelled");
  console.log("PASS role, owner, session, active/verified and download authorization, historical and waiting orders");

  const local = () => read(buyer,"buyer/1");
  assert.match(summary(await read(buyer,"buyer/4")), /awaiting batch/);
  assert.match(summary(await read(buyer,"buyer/3")), /No audit record/);
  assert.equal((await read(alpha,"supplier/1")).orderId, null);
  const guestAccess = await fetch(base + path + "buyer/1", { credentials: "omit" });
  assert.equal(guestAccess.status, 401);
  const pending = await local();
  assert.equal(pending.state, "pending");
  assert.equal(pending.snapshot.state, "match");
  const original = (await db.query("SELECT canonical_payload FROM procurement_audit_outbox WHERE reputation_batch_id=1")).rows[0];
  assert.ok(original.canonical_payload.includes("917331"));
  assert.equal(pending.snapshot.recomputedDigest, keccak256(toUtf8Bytes(original.canonical_payload)));
  assert.equal((await read(other,"buyer/917331")).recordedDigest, pending.recordedDigest);
  assert.equal((await read(alpha,"supplier/1")).snapshot.state, "match");

  const update = (set, args=[]) => db.query("UPDATE procurement_audit_outbox SET " + set + " WHERE reputation_batch_id=1",args);
  await update("status='processing',lease_until=NOW()+INTERVAL '20 seconds',attempt_count=1");
  assert.equal((await local()).state, "processing");
  await update("status='retry',lease_until=NULL,error_code='synthetic-secret'");
  assert.equal((await local()).state, "retry");
  await update("status='conflict'");
  assert.equal((await local()).state, "conflict");
  await update("status='failed'");
  const absent = await local();
  assert.equal(absent.state, "failed");
  assert.equal(absent.receipt.state, "missing");
  assert.equal(absent.receipt.transactionHash, null);
  assert.equal(absent.receipt.status, null);
  await update("transaction_hash='synthetic-secret',receipt_status=1");
  assert.equal((await local()).receipt.state, "inconsistent");
  assert.match(summary(await local()), /Do not rely/);
  assert.equal((await local()).receipt.transactionHash, null);

  // Stored evidence fixture only. No signer, node, deployment or network request.
  const tx = id("fixture mined hash");
  const block = id("fixture block");
  const contract = wallet("gamma");
  await update(`status='anchored', error_code=NULL, chain_id='31337', genesis_hash=$1,
      contract_address=$2, writer_address=$3, runtime_hash=$4, deployment_block=1,
      signed_transaction='synthetic-secret', submitted_hash=$5, transaction_hash=$5,
      receipt_writer_address=$3, block_number=99, block_hash=$6, receipt_status=1,gas_used=42000,gas_price=0`,
    [id("fixture genesis"),contract,wallet("alpha"),id("fixture runtime"),tx,block]);
  const before = async () => (await db.query(`SELECT status,attempt_count,lease_generation,updated_at,
    (SELECT count(*) FROM procurement_audit_submission_history) AS events
    FROM procurement_audit_outbox WHERE reputation_batch_id=1`)).rows[0];
  const saved = await before();
  for (const [token, route, title] of [[buyer,"buyer","Buyer dashboard"], [alpha,"supplier","Supplier dashboard"]]) {
    const page = await fetch(base + "/supply-chain/" + route + "/dashboard", {
      headers: { Cookie: "bugbounty_session=" + token }, redirect: "manual",
    });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes(title));
    assert.ok(!html.includes("PRIVATE OTHER PURCHASE") && !html.includes("synthetic-secret"));
  }
  for (const [token, target] of [[buyer,"buyer/1"],[alpha,"supplier/1"]]) {
    for (const download of [false,true]) {
      const proof = await read(token, target, 200, download);
      assert.equal(proof.state, "anchored");
      const rendered = summary(proof);
      assert.ok(rendered.includes(tx) && rendered.includes(block) && rendered.includes(proof.recordedDigest));
      assert.match(rendered, /Live network check[\s\S]*Not performed/);
      assert.ok(!rendered.includes("917331") && !rendered.includes("synthetic-secret"));
      assert.equal(proof.receipt.state, "stored_success");
      assert.equal(proof.receipt.status, 1);
      assert.equal(proof.receipt.transactionHash, tx);
      assert.equal(proof.receipt.blockNumber, "99");
      assert.equal(proof.receipt.blockHash, block);
      assert.equal(proof.receipt.contract, contract);
      assert.equal(proof.receipt.chainId, "31337");
      assert.equal(proof.orderId, token === buyer ? "1" : null);
      assert.equal(proof.batchId, "1");
      assert.equal(proof.snapshot.state, "match");
      assert.deepEqual(proof.history.map(h=>h.status), ["anchored","failed","conflict","retry","processing"]);
      assert.match(proof.limitations, /physical delivery/);
    }
  }
  assert.deepEqual(await before(), saved);
  console.log("PASS mixed-buyer privacy, local digest, stored success, redacted history and authenticated JSON downloads");

  await update("transaction_hash=$1", [id("different transaction")]);
  assert.equal((await local()).receipt.state, "inconsistent");
  await update("transaction_hash=$1,block_hash='invalid'",[tx]);
  assert.equal((await local()).receipt.state, "inconsistent");
  await update("block_hash=$1,status='failed',receipt_status=0", [block]);
  assert.equal((await local()).receipt.state, "stored_revert");
  await update("status='anchored',receipt_status=1");
  await db.query("UPDATE reputation_batches SET batch_score=99 WHERE id=1");
  assert.equal((await local()).snapshot.state, "inconsistent_batch");
  assert.match(summary(await local()), /Mismatch/);
  await db.query("UPDATE reputation_batches SET batch_score=100 WHERE id=1");
  assert.equal((await local()).snapshot.state, "match");
  await assert.rejects(db.query("UPDATE procurement_audit_outbox SET canonical_payload='changed' WHERE reputation_batch_id=1"));
  // Simulate corrupt imports on separate newly created rows. Never remove the immutable trigger.
  for (const [batch, payload, state] of [[4,"{","invalid"],[5,original.canonical_payload + " ","mismatch"]]) {
    await db.query(`INSERT INTO reputation_batches (id,supplier_id,batch_number,order_count,batch_score,
      previous_reputation,updated_reputation) VALUES ($1::bigint,1,$1::bigint::integer,3,100,50,75)`, [batch]);
    await db.query(`INSERT INTO procurement_audit_outbox
      (reputation_batch_id,dataset_namespace,payload_version,audit_key,canonical_payload,payload_digest)
      VALUES ($1,'synthetic-test-v1',1,$2,$3,$4)`, [batch,id("key"+batch),payload,id("digest"+batch)]);
    const corrupt = await read(alpha,"supplier/" + batch);
    assert.equal(corrupt.snapshot.state,state);
  }
  assert.equal((await fetch(base + path + "buyer/1", { method: "POST" })).status, 405);
  console.log("PASS dashboard HTTP and React rendering of waiting, missing, successful and inconsistent stored evidence");
  console.log("PASS altered snapshot, relational inconsistency, tampered receipt, stored revert and read-only access");
});
