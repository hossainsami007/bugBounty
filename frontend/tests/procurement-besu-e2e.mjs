// Phase 8F functional validation. Run from frontend with a new evidence directory
// and the already verified isolated eight-node network. No development database is used.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { freemem } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Contract, id, keccak256, toUtf8Bytes } from "ethers";
import { AuditChain, submitNextAudit } from "../src/lib/procurement-audit-submission.ts";
import { withOrderServer } from "./order-server.mjs";
import { checkMemory, deployAudit, receiptEvidence, verifiedTarget } from "./besu-procurement-deployment.mjs";

const evidenceDir = process.argv[2];
assert.match(evidenceDir ?? "", /^D:\\Besu-Network\\phase8f-\d{8}-\d{6}$/);
const evidenceFile = join(evidenceDir, "execution.json");
const memoryFile = join(evidenceDir, "memory.ndjson");
const evidence = {};
writeFileSync(evidenceFile, "{}", { flag: "wx" });
writeFileSync(memoryFile, "", { flag: "wx" });
function checkpoint(name, value) {
  evidence[name] = value;
  writeFileSync(evidenceFile, JSON.stringify(evidence, null, 2));
}
let lowMemory = false;
function sampleMemory() {
  const freeGiB = freemem() / 1024 ** 3;
  appendFileSync(memoryFile, JSON.stringify({ timestamp: new Date().toISOString(), freeGiB }) + "\n");
  if (freeGiB < 1.5) lowMemory = true;
}
function guard() {
  sampleMemory();
  if (lowMemory) throw new Error("Phase 8F memory limit reached");
  checkMemory();
}
const monitor = setInterval(sampleMemory, 5000);
monitor.unref();
let target, chain, stage = "deployment preflight";
try {
  guard();
  target = await verifiedTarget();
  checkpoint("preflight", target.preflight);
  const dataset = "phase8f-" + evidenceDir.slice(-15).toLowerCase();
  await withOrderServer(async ({ db, request, buyer, alpha, beta }) => {
    try {
      stage = "disposable migrations";
      guard();
      await db.query(readFileSync("../database/migrations/010_procurement_audit_submission.sql", "utf8"));
      checkpoint("database", { disposable: true, migrations: ["008", "009", "010"],
        authentication: "synthetic verified participant records and signed sessions" });
      stage = "authenticated procurement";
      for (const [session, name, capacity] of [[alpha, "Phase8F Alpha", 10], [beta, "Phase8F Beta", 20]]) {
        guard();
        await request(session, { supplierName: name, productCategory: "Parts", availableCapacity: capacity },
          201, "/api/supply-chain/suppliers");
      }
      const list = async (query = "") => (await request(buyer, undefined, 200, "/api/supply-chain/buyer/suppliers" + query)).suppliers;
      const before = await list();
      const eligible = await list("?quantity=20");
      assert.equal(eligible.length, 1);
      const supplier = eligible[0];
      assert.equal(supplier.supplier_name, "Phase8F Beta");
      assert.equal(supplier.current_reputation, "50.00");
      checkpoint("selection", { before, eligible });
      const orders = [];
      for (let i = 0; i < 3; i++) {
        guard();
        const { order } = await request(buyer, { supplierId: Number(supplier.id), quantity: 20,
          productName: "Synthetic procurement " + (i + 1), expectedDeliveryDate: "2099-01-01" },
        201, "/api/supply-chain/orders");
        assert.equal(order.supplier_id, supplier.id);
        for (const action of ["accept", "deliver"]) await request(beta, { orderId: order.id, action }, 200);
        await request(buyer, { orderId: order.id, action: "verify", deliveryOnTime: true,
          qualityAccepted: true, quantityAccepted: true }, 200, "/api/supply-chain/buyer/orders");
        orders.push(order.id);
        if (i < 2) assert.deepEqual(await list(), before);
      }
      const after = await list();
      assert.equal(after[0].id, supplier.id);
      assert.equal(after[0].current_reputation, "75.00");
      assert.equal(after[0].completed_batches, 1);
      const batches = (await db.query("SELECT * FROM reputation_batches")).rows;
      assert.equal(batches.length, 1);
      assert.equal(batches[0].order_count, 3);
      assert.equal(batches[0].batch_score, "100.00");
      const performance = (await db.query("SELECT order_id, delivery_on_time, quality_accepted, quantity_accepted, performance_score, verification_status FROM order_performance ORDER BY id")).rows;
      assert.equal(performance.length, 3);
      assert(performance.every(r => r.verification_status === "verified" && r.performance_score === "100.00"));
      const outbox = (await db.query("SELECT id,reputation_batch_id,dataset_namespace,audit_key,canonical_payload,payload_digest,status FROM procurement_audit_outbox")).rows;
      assert.equal(outbox.length, 1);
      const record = outbox[0];
      assert.equal(record.status, "pending");
      assert.equal(record.dataset_namespace, dataset);
      assert.equal(record.payload_digest, keccak256(toUtf8Bytes(record.canonical_payload)));
      checkpoint("procurement", { orders, performance, batches, before, after, outbox: record });

      stage = "deployment and local writer funding";
      guard();
      const { config, writer, audit } = await deployAudit(target, checkpoint);
      chain = new AuditChain(config, writer.privateKey);
      await chain.verify();
      stage = "actual audit submission";
      guard();
      const statuses = [];
      let status;
      for (let attempt = 0; attempt < 8; attempt++) {
        guard();
        status = await submitNextAudit(db, chain);
        statuses.push(status);
        const progress = (await db.query("SELECT status,submitted_hash,transaction_hash,attempt_count,error_code,next_attempt_at FROM procurement_audit_outbox")).rows[0];
        checkpoint("submissionProgress", { statuses, progress });
        if (status === "anchored" || progress.status === "anchored") break;
        assert(!["failed", "conflict", "blocked"].includes(status), "Audit submission failed");
        const wait = Math.max(1000, new Date(progress.next_attempt_at).getTime() - Date.now() + 250);
        assert(wait <= 300000, "Unexpected retry interval");
        await delay(wait);
      }
      const anchored = (await db.query(`SELECT id, status, attempt_count, audit_key, payload_digest,
        canonical_payload, chain_id, genesis_hash, contract_address, writer_address, receipt_writer_address,
        runtime_hash, submitted_hash, transaction_hash, block_number, block_hash, receipt_status, gas_used, gas_price
        FROM procurement_audit_outbox`)).rows[0];
      assert.equal(anchored.status, "anchored");
      assert.equal(anchored.receipt_status, 1);
      assert.equal(anchored.receipt_writer_address, writer.address);
      assert.equal(anchored.transaction_hash, anchored.submitted_hash);
      assert.equal(anchored.canonical_payload, record.canonical_payload);
      const receipt = await target.providers[0].getTransactionReceipt(anchored.transaction_hash);
      assert.equal(receipt.status, 1);
      assert.equal(receipt.from, writer.address);
      assert.equal(receipt.blockHash, anchored.block_hash);
      assert.equal(String(receipt.gasUsed), anchored.gas_used);
      assert.equal(await audit.getBatchDigest(record.audit_key), record.payload_digest);
      const events = receipt.logs.filter(log => log.address === config.address).map(log => ({
        address: log.address, topics: [...log.topics], data: log.data, transactionHash: receipt.hash,
      }));
      assert.equal(events.length, 1);
      assert.equal(events[0].topics[0], id("BatchRecorded(bytes32,bytes32,address)"));
      checkpoint("audit", { anchored, receipt: receiptEvidence(receipt), events });

      stage = "eight-node finalized commitment comparison";
      guard();
      let common;
      for (let i = 0; i < 20; i++) {
        common = Math.min(...await Promise.all(target.providers.map(provider => provider.getBlockNumber())));
        if (common >= receipt.blockNumber) break;
        await delay(1000);
      }
      assert(common >= receipt.blockNumber);
      const nodes = await Promise.all(target.providers.map(async (provider, index) => {
        await provider.verify();
        const block = await provider.getBlock(common);
        const contract = new Contract(config.address, ["function getBatchDigest(bytes32) view returns(bytes32)"], provider);
        const digest = await contract.getBatchDigest(record.audit_key, { blockTag: common });
        const nodeReceipt = await provider.getTransactionReceipt(receipt.hash);
        assert.equal(digest, record.payload_digest);
        assert.equal(nodeReceipt?.blockHash, receipt.blockHash);
        assert.equal(keccak256(await provider.getCode(config.address, common)), config.runtimeHash);
        return { node: index + 1, common, blockHash: block.hash, stateRoot: block.stateRoot, digest,
          transactionHash: nodeReceipt.hash, receiptBlockHash: nodeReceipt.blockHash };
      }));
      assert.equal(new Set(nodes.map(node => node.blockHash)).size, 1);
      assert.equal(new Set(nodes.map(node => node.stateRoot)).size, 1);
      checkpoint("allNodes", nodes);
      stage = "duplicate prevention";
      const countBefore = await target.providers[0].getTransactionCount(writer.address, "latest");
      assert.equal(await submitNextAudit(db, chain), "idle");
      const countAfter = await target.providers[0].getTransactionCount(writer.address, "latest");
      assert.equal(countAfter, countBefore);
      const logs = await target.providers[0].getLogs({ address: config.address, fromBlock: config.deploymentBlock,
        toBlock: "latest", topics: [id("BatchRecorded(bytes32,bytes32,address)"), record.audit_key] });
      assert.equal(logs.length, 1);
      assert.equal(logs[0].transactionHash, anchored.transaction_hash);
      const history = (await db.query("SELECT attempt_number,status,error_code,submitted_hash,transaction_hash FROM procurement_audit_submission_history ORDER BY id")).rows;
      checkpoint("duplicateCheck", { worker: "idle", countBefore, countAfter, eventCount: logs.length, history });
      checkpoint("result", "PASS");
      console.log("PASS Phase 8F authenticated procurement, actual Besu audit, eight-node consistency and duplicate prevention");
    } catch {
      checkpoint("failureStage", stage);
      throw new Error("Phase 8F failed at " + stage + "; inspect public checkpoint evidence");
    } finally {
      chain?.provider.destroy();
      target.providers.forEach(provider => provider.destroy());
      clearInterval(monitor);
      sampleMemory();
    }
  }, async () => { process.env.PROCUREMENT_DATASET_NAMESPACE = dataset; });
} catch {
  checkpoint("failureStage", stage);
  console.error("Phase 8F stopped at " + stage);
  process.exitCode = 1;
} finally {
  clearInterval(monitor);
  chain?.provider.destroy();
  target?.providers.forEach(provider => provider.destroy());
}
