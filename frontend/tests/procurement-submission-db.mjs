// Uses only a newly created disposable PostgreSQL container.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { id } from "ethers";
import pg from "pg";
import { canonicalBatch } from "../src/lib/procurement-audit.ts";
import { submitNextAudit } from "../src/lib/procurement-audit-submission.ts";

const password = randomBytes(24).toString("hex");
const docker = (...args) => execFileSync("docker", args, {
  encoding: "utf8", env: { ...process.env, POSTGRES_PASSWORD: password },
}).trim();
const container = docker("run", "--rm", "-d", "--tmpfs", "/var/lib/postgresql/data", "-p",
  "127.0.0.1::5432", "-e", "POSTGRES_PASSWORD", "postgres:17");
let db;
try {
  const port = docker("port", container, "5432/tcp").split(":").pop();
  db = new pg.Pool({ host: "127.0.0.1", port: Number(port), user: "postgres", password,
    database: "postgres", connectionTimeoutMillis: 2000 });
  for (let i = 0; ; i++) {
    try { await db.query("SELECT 1"); break; }
    catch { if (i >= 40) throw new Error("Disposable PostgreSQL unavailable"); await delay(500); }
  }
  await db.query("CREATE TABLE participants (id BIGINT PRIMARY KEY); INSERT INTO participants VALUES (1)");
  for (const name of ["008_supply_chain_schema", "009_procurement_audit_outbox"]) {
    await db.query(readFileSync("../database/migrations/" + name + ".sql", "utf8"));
  }
  await db.query(`INSERT INTO supplier_profiles (participant_id,supplier_name,product_category)
      VALUES (1,'Synthetic','Test');
    INSERT INTO reputation_batches (supplier_id,batch_number,order_count,batch_score,previous_reputation,updated_reputation)
      VALUES (1,1,1,100,50,75)`);
  const canonical = canonicalBatch({
    version: 1, dataset_namespace: "synthetic", batch_id: "1", supplier_id: "1", batch_number: 1,
    order_count: 1, batch_score: "100", previous_reputation: "50", updated_reputation: "75",
    parameters: { k: 1, alpha: "0.5" }, records: [{
      id: "1", order_id: "1", delivery_on_time: true, quality_accepted: true, quantity_accepted: true,
      performance_score: "100", verified_at: "2026-01-01T00:00:00.000000Z",
    }],
  });
  await db.query(`INSERT INTO procurement_audit_outbox
    (reputation_batch_id,dataset_namespace,payload_version,audit_key,canonical_payload,payload_digest)
    VALUES (1,'synthetic',1,$1,$2,$3)`, [canonical.key, canonical.payload, canonical.digest]);
  await db.query(readFileSync("../database/migrations/010_procurement_audit_submission.sql", "utf8"));
  const selected = async () => (await db.query("SELECT * FROM procurement_audit_outbox")).rows[0];
  assert.equal((await selected()).canonical_payload, canonical.payload);
  await assert.rejects(db.query("UPDATE procurement_audit_outbox SET canonical_payload='changed'"));
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const first = submitNextAudit(db, { async verify() { enter(); await held; throw new Error("mock temporary RPC failure"); } });
  await entered;
  assert.equal(await submitNextAudit(db, {}), "busy");
  release();
  assert.equal(await first, "blocked");
  assert.equal((await selected()).attempt_count, 0);
  assert.equal((await selected()).status, "pending");
  let checks = 0;
  assert.equal(await submitNextAudit(db, { async verify() {
    if (++checks === 2) throw new Error("mock identity failure during processing");
  } }), "blocked");
  assert.equal((await selected()).attempt_count, 0);
  assert.equal((await selected()).status, "retry");
  assert.equal(await submitNextAudit(db, { async verify() {} }), "idle");
  await db.query("UPDATE procurement_audit_outbox SET status='processing', lease_until=NOW()-INTERVAL '1 second'");
  const address = "0x0000000000000000000000000000000000000001";
  const historicalWriter = "0x0000000000000000000000000000000000000002";
  const fakeHash = id("synthetic transaction");
  const mockedChain = {
    config: { chainId: 31337n, genesis: id("genesis"), address, writer: address,
      runtimeHash: id("runtime"), deploymentBlock: 1 },
    async verify() {},
    contract: { async getBatchDigest() { return canonical.digest; } },
    provider: { async getLogs() { return [{ transactionHash: fakeHash }]; } },
    async evidence() { return { reverted: false, receipt: { blockNumber: 2, blockHash: id("block"),
      status: 1, gasUsed: 48940n, gasPrice: 1n, from: historicalWriter } }; },
  };
  assert.equal(await submitNextAudit(db, mockedChain), "anchored");
  const final = await selected();
  assert.equal(final.attempt_count, 1);
  assert.equal(final.transaction_hash, fakeHash);
  assert.equal(final.payload_digest, canonical.digest);
  assert.equal(final.canonical_payload, canonical.payload);
  assert.equal(final.lease_until, null);
  assert.equal(final.writer_address, historicalWriter);
  assert.equal(final.receipt_writer_address, historicalWriter);
  assert.equal(await submitNextAudit(db, mockedChain), "idle");
  const history = (await db.query("SELECT status FROM procurement_audit_submission_history ORDER BY id")).rows;
  assert.deepEqual(history.map(record => record.status), ["processing", "retry", "processing", "processing", "anchored"]);

  // A separate synthetic batch exercises the real database's prepared transaction lifecycle.
  await db.query(`INSERT INTO reputation_batches (supplier_id,batch_number,order_count,batch_score,previous_reputation,updated_reputation)
      VALUES (1,2,1,100,75,87.50)`);
  const next = canonicalBatch({ ...JSON.parse(canonical.payload), batch_id: "2", batch_number: 2 });
  await db.query(`INSERT INTO procurement_audit_outbox
    (reputation_batch_id,dataset_namespace,payload_version,audit_key,canonical_payload,payload_digest)
    VALUES (2,'synthetic',1,$1,$2,$3)`, [next.key, next.payload, next.digest]);
  const preparedRow = async () => (await db.query("SELECT * FROM procurement_audit_outbox WHERE reputation_batch_id=2")).rows[0];
  const raw = "0x1234"; // Synthetic signed-byte placeholder: chain operations are mocked here.
  const hash = id("prepared transaction");
  let prepared = 0, broadcast = 0, verifyCalls = 0;
  let mined = false;
  const receipt = { blockNumber: 3, blockHash: id("prepared block"), status: 1,
    gasUsed: 48940n, gasPrice: 1n, from: address };
  const preparedChain = {
    ...mockedChain,
    async verify() { if (++verifyCalls === 3) throw new Error("mock identity interruption before broadcast"); },
    contract: { async getBatchDigest() { return mined ? next.digest : "0x" + "0".repeat(64); } },
    async prepare() { prepared++; return { raw, hash }; },
    assertPrepared(row) { assert.equal(row.signed_transaction, raw); assert.equal(row.submitted_hash, hash); },
    provider: {
      async broadcastTransaction(bytes) {
        const persisted = await preparedRow();
        assert.equal(persisted.signed_transaction, bytes);
        assert.equal(persisted.submitted_hash, hash);
        broadcast++;
        mined = true;
        // Simulate another lease generation replacing this worker while the receipt is being retrieved.
        await db.query("UPDATE procurement_audit_outbox SET lease_generation=lease_generation+1 WHERE reputation_batch_id=2");
      },
      async getLogs() { return [{ transactionHash: hash }]; },
    },
    async evidence(_row, txHash) {
      assert.equal(txHash, hash);
      return mined ? { reverted: false, receipt } : null;
    },
  };
  assert.equal(await submitNextAudit(db, preparedChain), "blocked");
  const interrupted = await preparedRow();
  assert.equal(interrupted.status, "retry");
  assert.equal(interrupted.attempt_count, 0);
  assert.equal(interrupted.signed_transaction, raw);
  assert.equal(interrupted.submitted_hash, hash);
  assert.equal(interrupted.writer_address, address);
  assert.equal(broadcast, 0);
  await assert.rejects(db.query("UPDATE procurement_audit_outbox SET writer_address=$1 WHERE reputation_batch_id=2", [historicalWriter]));
  await assert.rejects(db.query("UPDATE procurement_audit_outbox SET submitted_hash=$1 WHERE reputation_batch_id=2", [id("different")]));
  await db.query("UPDATE procurement_audit_outbox SET next_attempt_at=NOW() WHERE reputation_batch_id=2");
  await assert.rejects(submitNextAudit(db, preparedChain), /LEASE_LOST/);
  const stale = await preparedRow();
  assert.equal(stale.status, "processing");
  assert.equal(stale.transaction_hash, null);
  assert.equal(stale.submitted_hash, hash);
  assert.equal(broadcast, 1);
  // Expire the replacement lease, then reconcile the same mined transaction.
  await db.query("UPDATE procurement_audit_outbox SET lease_until=NOW()-INTERVAL '1 second' WHERE reputation_batch_id=2");
  assert.equal(await submitNextAudit(db, preparedChain), "anchored");
  const recovered = await preparedRow();
  assert.equal(recovered.submitted_hash, hash);
  assert.equal(recovered.transaction_hash, hash);
  assert.equal(recovered.signed_transaction, raw);
  assert.equal(recovered.receipt_writer_address, address);
  assert.equal(prepared, 1);
  assert.equal(broadcast, 1);
  assert.equal(recovered.canonical_payload, next.payload);
  console.log("PASS prepared persistence, identity interruption, stale lease fencing, expired lease and same-transaction recovery");
  console.log("PASS actual PostgreSQL migration, immutable payload, concurrent claim, retry, expired lease and history (mocked chain)");
} finally {
  await db?.end();
  docker("stop", container);
}
