// Uses only a newly created disposable PostgreSQL container.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { id, Wallet, Transaction, Interface, ZeroHash } from "ethers";
import pg from "pg";
import { canonicalBatch } from "../src/lib/procurement-audit.ts";
import { AuditChain, auditHealth, reconcileAudit, submitNextAudit } from "../src/lib/procurement-audit-submission.ts";

const password = randomBytes(24).toString("hex");
const docker = (...args) => execFileSync("docker", args, {
  encoding: "utf8", env: { ...process.env, POSTGRES_PASSWORD: password },
}).trim();
const container = docker("run", "--rm", "-d", "--tmpfs", "/var/lib/postgresql/data", "-p",
  "127.0.0.1::5432", "-e", "POSTGRES_PASSWORD", "postgres:17");
let db;
try {
  const port = docker("port", container, "5432/tcp").split(":").pop();
  function checkHealth(state, code) {
    const run = spawnSync(process.execPath, ["scripts/submit-procurement-audit.ts", "health"], {
      encoding: "utf8", timeout: 15000, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
        DATABASE_URL: `postgres://postgres:${password}@127.0.0.1:${port}/postgres` },
    });
    assert.equal(run.status, code);
    assert.ok(!run.stdout.includes(password) && !run.stderr.includes(password));
    const output = JSON.parse(run.stdout);
    assert.equal(output.state, state);
    assert.ok(!/signed_transaction|private_key|0x[0-9a-f]{40}/i.test(run.stdout));
  }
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
  assert.equal(await submitNextAudit(db, { async verify() {} }), "retryable");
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
  const receipt = { hash, blockNumber: 3, blockHash: id("prepared block"), status: 1,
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
  assert.equal((await auditHealth(db)).state, "idle");
  checkHealth("idle", 0);
  async function enqueue(n) {
    const batch = canonicalBatch({ ...JSON.parse(canonical.payload), batch_id: String(n), batch_number: n });
    await db.query(`INSERT INTO reputation_batches (supplier_id,batch_number,order_count,batch_score,previous_reputation,updated_reputation)
      VALUES (1,$1,1,100,50,75)`, [n]);
    await db.query(`INSERT INTO procurement_audit_outbox
      (reputation_batch_id,dataset_namespace,payload_version,audit_key,canonical_payload,payload_digest)
      VALUES ($1,'synthetic',1,$2,$3,$4)`, [n,batch.key,batch.payload,batch.digest]);
    return batch;
  }
  const third = await enqueue(3);
  const fourth = await enqueue(4);
  const read = async () => (await db.query("SELECT * FROM procurement_audit_outbox WHERE id=3")).rows[0];
  assert.equal((await auditHealth(db)).state, "pending");
  const writer = Wallet.createRandom();
  const abi = new Interface(["function recordBatch(bytes32,bytes32)",
    "event BatchRecorded(bytes32 indexed key,bytes32 indexed digest,address indexed writer)"]);
  const data = abi.encodeFunctionData("recordBatch",[third.key,third.digest]);
  const signed = await writer.signTransaction({ chainId: 31337n, nonce: 7, to: address, data,
    type: 0, gasLimit: 100000n, gasPrice: 1n });
  const tx = Transaction.from(signed);
  const blockHash = id("late block");
  const event = abi.encodeEventLog("BatchRecorded",[third.key,third.digest,writer.address]);
  const late = { ...receipt, hash: tx.hash, blockHash, from: writer.address, to: address,
    logs: [{ ...event, address }] };
  let digest = ZeroHash, visible = null, sends = 0, signs = 0;
  const restart = () => ({
    config: { ...mockedChain.config, writer: writer.address },
    async verify() {},
    async prepare() { signs++; return { raw: signed, hash: tx.hash }; },
    assertPrepared: AuditChain.prototype.assertPrepared,
    evidence: AuditChain.prototype.evidence,
    contract: { async getBatchDigest() { return digest; } },
    provider: {
      async broadcastTransaction() { sends++; },
      async getTransactionReceipt(h) { assert.equal(h, tx.hash); return visible; },
      async getTransaction() { return { hash: tx.hash, nonce: 7, chainId: 31337n, data, from: writer.address,
        to: address, blockNumber: 3, blockHash }; },
      async getBlock() { return { hash: blockHash }; },
    },
  });
  // A valid historical commitment cannot prove the original transaction's outcome.
  const otherHash = id("another writer's matching commitment");
  const otherEvent = abi.encodeEventLog("BatchRecorded", [third.key, third.digest, historicalWriter]);
  let lookups = 0;
  for (let attempt = 1; attempt <= 8; attempt++) {
    await db.query("UPDATE procurement_audit_outbox SET next_attempt_at=NOW() WHERE id=3");
    const ordinary = restart();
    ordinary.provider.getLogs = async () => { lookups++; return [{ transactionHash: otherHash }]; };
    ordinary.provider.getTransactionReceipt = async h => h === otherHash
      ? { ...late, hash: otherHash, from: historicalWriter, logs: [{ ...otherEvent, address }] } : null;
    const originalLookup = ordinary.provider.getTransaction;
    ordinary.provider.getTransaction = async h => h === otherHash
      ? { ...await originalLookup(), hash: otherHash, from: historicalWriter } : originalLookup();
    assert.equal(await submitNextAudit(db, ordinary), attempt === 8 ? "failed" : "retry");
    if (attempt === 1) {
      digest = third.digest;
      assert.equal((await auditHealth(db)).state, "retryable");
      checkHealth("retryable", 2);
      assert.equal(await submitNextAudit(db, restart()), "retryable");
    }
  }
  const health = await auditHealth(db);
  assert.equal(lookups, 0);
  assert.equal((await read()).transaction_hash, null);
  assert.equal((await read()).submitted_hash, tx.hash);
  assert.equal((await db.query("SELECT attempt_count FROM procurement_audit_outbox WHERE id=4")).rows[0].attempt_count, 0);
  assert.equal(health.state, "blocked");
  assert.equal(health.blocker, "3");
  assert.equal(health.pending, 1);
  assert.equal(health.prepared_attempts, 8);
  assert.equal(health.prepared_reason, "RECEIPT_PENDING");
  checkHealth("blocked", 3);
  const unavailable = restart();
  unavailable.verify = async () => { throw Error("synthetic identity interruption"); };
  const generation = (await read()).lease_generation;
  assert.equal(await reconcileAudit(db, unavailable, "3"), "blocked");
  assert.equal((await read()).lease_generation, generation);
  const mismatch = restart();
  mismatch.config.genesis = id("unexpected genesis");
  assert.equal(await reconcileAudit(db, mismatch, "3"), "unresolved");
  assert.equal((await read()).error_code, "CHAIN_BINDING_MISMATCH");
  assert.equal(await submitNextAudit(db, restart()), "blocked");
  assert.equal(await reconcileAudit(db, restart(), "4"), "ineligible");
  assert.equal(await reconcileAudit(db, restart(), "3"), "unresolved");
  digest = id("different digest");
  assert.equal(await reconcileAudit(db, restart(), "3"), "conflict");
  digest = third.digest;
  assert.equal(await reconcileAudit(db, restart(), "3"), "conflict");
  visible = { ...late, logs: [] };
  assert.equal(await reconcileAudit(db, restart(), "3"), "conflict");
  visible = late;
  const wrongNonce = restart();
  const originalTx = await wrongNonce.provider.getTransaction();
  wrongNonce.provider.getTransaction = async () => ({ ...originalTx, nonce: 8 });
  assert.equal(await reconcileAudit(db, wrongNonce, "3"), "conflict");
  assert.equal((await read()).error_code, "INVALID_RECEIPT");
  assert.equal((await read()).transaction_hash, null);
  const lost = restart();
  lost.provider.getTransactionReceipt = async () => {
    await db.query("UPDATE procurement_audit_outbox SET lease_generation=lease_generation+1 WHERE id=3");
    return late;
  };
  await assert.rejects(reconcileAudit(db, lost, "3"), /LEASE_LOST/);
  assert.equal((await auditHealth(db)).state, "processing");
  await db.query("UPDATE procurement_audit_outbox SET lease_until=NOW()-INTERVAL '1 second' WHERE id=3");
  assert.equal(await submitNextAudit(db, restart()), "blocked");
  const recovering = restart();
  let resume, started;
  const wait = new Promise(resolve => { resume = resolve; });
  const reading = new Promise(resolve => { started = resolve; });
  recovering.provider.getTransactionReceipt = async () => { started(); await wait; return late; };
  const work = reconcileAudit(db, recovering, "3");
  await reading;
  try {
    assert.equal(await reconcileAudit(db, restart(), "3"), "busy");
    assert.equal(await submitNextAudit(db, restart()), "busy");
  } finally { resume(); }
  assert.equal(await work, "anchored");
  const resolved = await read();
  assert.equal(resolved.attempt_count, 8);
  assert.equal(resolved.transaction_hash, tx.hash);
  assert.ok(resolved.signed_transaction === signed);
  assert.equal(resolved.receipt_writer_address, writer.address);
  assert.equal(signs, 1);
  assert.equal(sends, 1);
  assert.equal(await reconcileAudit(db, restart(), "3"), "ineligible");
  assert.equal((await auditHealth(db)).state, "pending");
  assert.equal(await submitNextAudit(db, { ...mockedChain,
    contract: { async getBatchDigest() { return fourth.digest; } } }), "anchored");
  assert.equal((await auditHealth(db)).state, "idle");
  const transitions = (await db.query("SELECT status FROM procurement_audit_submission_history WHERE outbox_id=3 ORDER BY id")).rows;
  assert.equal(transitions.filter(r => r.status === "anchored").length, 1);
  assert.ok(transitions.some(r => r.status === "conflict"));
  console.log("PASS health CLI without writer, exit codes 0/2/3, chain mismatch and nonce mismatch");
  const fifth = await enqueue(5);
  const call = abi.encodeFunctionData("recordBatch", [fifth.key, fifth.digest]);
  const original = await writer.signTransaction({ chainId: 31337n, nonce: 8, to: address,
    data: call, type: 0, gasLimit: 100000n, gasPrice: 1n });
  const originalHash = Transaction.from(original).hash;
  const failed = restart();
  failed.prepare = async () => ({ raw: original, hash: originalHash });
  failed.provider.getTransactionReceipt = async () => null;
  digest = ZeroHash;
  await db.query("UPDATE procurement_audit_outbox SET attempt_count=7 WHERE id=5");
  assert.equal(await submitNextAudit(db, failed), "failed");
  assert.equal((await auditHealth(db)).state, "blocked");
  const sixth = await enqueue(6);
  digest = fifth.digest;
  assert.equal(await submitNextAudit(db, failed), "blocked");
  failed.provider.getTransactionReceipt = async () => ({ ...late, hash: originalHash, status: 0, logs: [] });
  failed.provider.getTransaction = async () => ({ ...originalTx, hash: originalHash, nonce: 8, data: call });
  assert.equal(await reconcileAudit(db, failed, "5"), "failed");
  const revertedRow = (await db.query("SELECT status,receipt_status,error_code FROM procurement_audit_outbox WHERE id=5")).rows[0];
  assert.deepEqual(revertedRow, { status: "failed", receipt_status: 0, error_code: "TRANSACTION_REVERTED" });
  assert.equal((await auditHealth(db)).state, "pending");
  assert.equal(await reconcileAudit(db, failed, "5"), "ineligible");
  assert.equal(await submitNextAudit(db, { ...mockedChain,
    contract: { async getBatchDigest() { return sixth.digest; } } }), "anchored");
  const historical = (await db.query("SELECT submitted_hash,transaction_hash,receipt_writer_address FROM procurement_audit_outbox WHERE id=6")).rows[0];
  assert.deepEqual(historical, { submitted_hash: null, transaction_hash: fakeHash, receipt_writer_address: historicalWriter });
  assert.equal((await auditHealth(db)).state, "attention");
  console.log("PASS verified revert consumes the nonce without anchoring");
  const seventh = await enqueue(7);
  const rotatedCall = abi.encodeFunctionData("recordBatch", [seventh.key, seventh.digest]);
  const bytes = await writer.signTransaction({ chainId: 31337n, nonce: 9, to: address,
    data: rotatedCall, type: 0, gasLimit: 100000n, gasPrice: 1n });
  const storedHash = Transaction.from(bytes).hash;
  const normal = restart();
  normal.prepare = async () => ({ raw: bytes, hash: storedHash });
  normal.provider.getTransactionReceipt = async () => null;
  digest = ZeroHash;
  assert.equal(await submitNextAudit(db, normal), "retry");
  const rotated = restart();
  rotated.config.writer = historicalWriter;
  digest = seventh.digest;
  const recorded = abi.encodeEventLog("BatchRecorded", [seventh.key, seventh.digest, writer.address]);
  rotated.provider.getTransactionReceipt = async h => {
    assert.equal(h, storedHash);
    return { ...late, hash: h, logs: [{ ...recorded, address }] };
  };
  rotated.provider.getTransaction = async () => ({ ...originalTx, nonce: 9, data: rotatedCall, hash: storedHash });
  await db.query("UPDATE procurement_audit_outbox SET next_attempt_at=NOW() WHERE id=7");
  assert.equal(await submitNextAudit(db, rotated), "anchored");
  const saved = (await db.query("SELECT * FROM procurement_audit_outbox WHERE id=7")).rows[0];
  assert.equal(saved.transaction_hash, storedHash);
  assert.equal(saved.submitted_hash, storedHash);
  assert.equal(saved.writer_address, writer.address);
  assert.equal(saved.receipt_writer_address, writer.address);
  assert.ok(saved.signed_transaction === bytes);
  assert.equal(saved.attempt_count, 2);
  console.log("PASS ordinary original receipt after writer rotation, historical lookup only for unsigned rows");
  console.log("PASS retry exhaustion, queue health, conflict, restart, stale and concurrent recovery, late receipt and subsequent work");
  console.log("PASS actual PostgreSQL migration, immutable payload, concurrent claim, retry, expired lease and history (mocked chain)");
} finally {
  await db?.end();
  docker("stop", container);
}
