import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { ContractFactory, JsonRpcProvider, Wallet, ZeroHash, id, keccak256 } from "ethers";
import { canonicalBatch } from "../src/lib/procurement-audit.ts";
import { AuditChain, createAuditRpcRequest, validateStoredAudit, submitNextAudit } from "../src/lib/procurement-audit-submission.ts";

const snapshot = canonicalBatch({
  version: 1, dataset_namespace: "test", batch_id: "1", supplier_id: "1",
  batch_number: 1, order_count: 1, batch_score: "100", previous_reputation: "50",
  updated_reputation: "75", parameters: { k: 1, alpha: "0.5" },
  records: [{ id: "1", order_id: "1", delivery_on_time: true, quality_accepted: true,
    quantity_accepted: true, performance_score: "100", verified_at: "2026-01-01T00:00:00.000000Z" }],
});
function row() {
  return { id: "1", reputation_batch_id: "1", dataset_namespace: "test", payload_version: 1,
    audit_key: snapshot.key, canonical_payload: snapshot.payload, payload_digest: snapshot.digest,
    attempt_count: 0, lease_generation: "0", signed_transaction: null, submitted_hash: null, chain_id: null };
}

// Explicitly mocked persistence. SQL semantics require the separate PostgreSQL integration suite.
function memoryPool(initial = row()) {
  let locked = false;
  const state = { ...initial, status: "pending" };
  let saveFailure = false;
  return {
    state,
    failReceiptOnce() { saveFailure = true; },
    async connect() {
      return {
        async query(sql, args) {
          if (sql.includes("pg_try_advisory_lock")) {
            if (locked) return { rows: [{ locked: false }] };
            locked = true;
            this.ownsLock = true;
            return { rows: [{ locked: true }] };
          }
          if (sql.includes("AS blocker")) return { rows: [{}] };
          if (sql.includes("WITH candidate")) {
            if (["anchored", "conflict", "failed"].includes(state.status)) return { rows: [] };
            state.status = "processing";
            state.attempt_count++;
            state.lease_generation = String(Number(state.lease_generation) + 1);
            return { rows: [{ ...state }] };
          }
          if (sql.includes("signed_transaction=$3")) {
            [state.signed_transaction, state.submitted_hash, state.chain_id, state.genesis_hash,
              state.contract_address, state.writer_address, state.runtime_hash, state.deployment_block] = args.slice(2);
          } else if (sql.includes("transaction_hash=$4")) {
            if (saveFailure) { saveFailure = false; throw new Error("mock database failure"); }
            [state.status, state.transaction_hash, state.block_number, state.block_hash,
              state.receipt_status, state.gas_used, state.gas_price, state.error_code, state.chain_id,
              state.genesis_hash, state.contract_address, state.writer_address,
              state.runtime_hash, state.deployment_block, state.receipt_writer_address] = args.slice(2);
          } else if (sql.includes("error_code=$4")) {
            [state.status, state.error_code] = args.slice(2);
            if (sql.includes("attempt_count=attempt_count-1")) state.attempt_count--;
          } else if (!sql.includes("lease_until=NOW()")) throw new Error("Unexpected mock query");
          return { rowCount: 1 };
        },
        release() { if (this.ownsLock) locked = false; },
      };
    },
  };
}

test("reject changed canonical payload, key, digest, namespace, and batch", () => {
  validateStoredAudit(row());
  for (const patch of [{ canonical_payload: snapshot.payload + " " }, { payload_digest: id("wrong") },
    { audit_key: id("wrong") }, { dataset_namespace: "other" }, { reputation_batch_id: "2" }]) {
    assert.throws(() => validateStoredAudit({ ...row(), ...patch }), /INVALID_COMMITMENT/);
  }
});

test("mocked transient verification failure, contention and invalid record", async () => {
  const pool = memoryPool();
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const first = submitNextAudit(pool, { async verify() {
    enter();
    await held;
    throw new Error("mock RPC failure");
  } });
  await entered;
  assert.equal(await submitNextAudit(pool, {}), "busy");
  release();
  assert.equal(await first, "blocked");
  assert.equal(pool.state.attempt_count, 0);
  assert.equal(pool.state.status, "pending");
  assert.equal(pool.state.signed_transaction, null);
  const invalid = memoryPool({ ...row(), payload_digest: id("wrong") });
  assert.equal(await submitNextAudit(invalid, { async verify() {} }), "failed");
  assert.equal(invalid.state.error_code, "INVALID_COMMITMENT");
});

test("RPC configuration accepts only explicit loopback IPs and blocks redirects", async () => {
  for (const url of ["http://localhost:8545", "http://127.1:8545", "http://2130706433:8545",
    "http://127.0.0.2:8545", "http://127.0.0.1.example.com", "https://example.com",
    "http://127.0.0.1@evil.example", "http://[::ffff:127.0.0.1]", "file:///tmp/test"]) {
    assert.throws(() => createAuditRpcRequest(url), /INVALID_CONFIGURATION/);
  }
  assert.doesNotThrow(() => createAuditRpcRequest("http://[::1]:8545"));
  let redirected = false;
  const target = createHttpServer((_req, res) => { redirected = true; res.end(); });
  await new Promise(resolve => target.listen(0, "127.0.0.1", resolve));
  const redirect = createHttpServer((_req, res) => {
    res.writeHead(302, { Location: "http://127.0.0.1:" + target.address().port });
    res.end();
  });
  await new Promise(resolve => redirect.listen(0, "127.0.0.1", resolve));
  try {
    await assert.rejects(createAuditRpcRequest("http://127.0.0.1:" + redirect.address().port).send(), /RPC_REDIRECT_REJECTED/);
    assert.equal(redirected, false);
  } finally {
    await Promise.all([target, redirect].map(server => new Promise(resolve => server.close(resolve))));
  }
});

test("actual ephemeral Hardhat contract, with mocked persistence and interrupted receipt save", async () => {
  const listener = createServer();
  await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const rpc = "http://127.0.0.1:" + port;
  const child = spawn(process.execPath, ["node_modules/hardhat/internal/cli/cli.js", "node", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd: "..", stdio: "ignore" });
  const provider = new JsonRpcProvider(rpc, 31337, { staticNetwork: true, cacheTimeout: -1, batchMaxCount: 1 });
  const workers = [];
  const makeChain = (config, wallet) => {
    const chain = new AuditChain(config, wallet.privateKey);
    workers.push(chain);
    return chain;
  };
  try {
    for (let i = 0; ; i++) {
      try { await provider.send("eth_chainId", []); break; }
      catch { if (i === 40 || child.exitCode !== null) throw new Error("Ephemeral node failed to start"); await delay(250); }
    }
    const writer = Wallet.createRandom().connect(provider);
    const admin = Wallet.createRandom();
    await provider.send("hardhat_setBalance", [writer.address, "0x56BC75E2D63100000"]);
    const artifact = JSON.parse(readFileSync("../artifacts/contracts/ProcurementAudit.sol/ProcurementAudit.json", "utf8"));
    const contract = await new ContractFactory(artifact.abi, artifact.bytecode, writer).deploy(admin.address, writer.address);
    const deployment = await contract.deploymentTransaction().wait();
    const address = await contract.getAddress();
    const config = { rpc, chainId: 31337n, genesis: (await provider.getBlock(0)).hash,
      address, runtimeHash: keccak256(await provider.getCode(address)), deploymentBlock: deployment.blockNumber, writer: writer.address };
    const chain = makeChain(config, writer);
    const workerProvider = chain.provider;
    await chain.verify();
    for (const [patch, expected] of [
      [{ chainId: 2026n }, "WRONG_CHAIN"], [{ genesis: id("wrong") }, "WRONG_CHAIN"],
      [{ runtimeHash: id("wrong") }, "WRONG_CONTRACT"], [{ writer: admin.address }, "UNAUTHORIZED_WRITER"],
      [{ address: admin.address }, "WRONG_CONTRACT"],
    ]) {
      const invalidChain = makeChain({ ...config, ...patch }, writer);
      await assert.rejects(invalidChain.verify(), new RegExp(expected));
      const pending = memoryPool();
      assert.equal(await submitNextAudit(pending, invalidChain), "blocked");
      assert.equal(pending.state.status, "pending");
      assert.equal(pending.state.attempt_count, 0);
    }
    const pool = memoryPool();
    pool.failReceiptOnce();
    assert.equal(await submitNextAudit(pool, chain), "retry");
    assert.equal(await contract.getBatchDigest(snapshot.key), snapshot.digest);
    const submitted = pool.state.submitted_hash;
    assert.equal(await submitNextAudit(pool, makeChain(config, writer)), "anchored");
    assert.equal(pool.state.transaction_hash, submitted);
    assert.equal(pool.state.receipt_status, 1);
    assert.equal(pool.state.canonical_payload, snapshot.payload);
    assert.equal(await submitNextAudit(pool, chain), "idle");
    const reconciled = memoryPool();
    assert.equal(await submitNextAudit(reconciled, chain), "anchored");
    assert.equal(reconciled.state.transaction_hash, submitted);
    assert.equal(reconciled.state.submitted_hash, null);
    const otherPayload = canonicalBatch({ ...JSON.parse(snapshot.payload), updated_reputation: "76" });
    const conflicting = memoryPool({ ...row(), canonical_payload: otherPayload.payload, payload_digest: otherPayload.digest });
    assert.equal(await submitNextAudit(conflicting, chain), "conflict");
    assert.equal(await contract.getBatchDigest(snapshot.key), snapshot.digest);
    assert.notEqual(await contract.getBatchDigest(snapshot.key), ZeroHash);
    function newPool(batchId) {
      const next = canonicalBatch({ ...JSON.parse(snapshot.payload), batch_id: batchId });
      return memoryPool({ ...row(), reputation_batch_id: batchId, audit_key: next.key,
        canonical_payload: next.payload, payload_digest: next.digest });
    }
    const timeout = newPool("2");
    const broadcast = workerProvider.broadcastTransaction.bind(workerProvider);
    workerProvider.broadcastTransaction = async () => { throw new Error("mock RPC timeout before acceptance"); };
    assert.equal(await submitNextAudit(timeout, chain), "retry");
    assert.equal(timeout.state.error_code, "RECEIPT_PENDING");
    const pendingHash = timeout.state.submitted_hash;
    workerProvider.broadcastTransaction = broadcast;
    assert.equal(await submitNextAudit(timeout, chain), "anchored");
    assert.equal(timeout.state.transaction_hash, pendingHash);

    const delayedReceipt = newPool("5");
    const getReceipt = workerProvider.getTransactionReceipt.bind(workerProvider);
    workerProvider.getTransactionReceipt = async () => null;
    assert.equal(await submitNextAudit(delayedReceipt, chain), "retry");
    assert.equal(delayedReceipt.state.error_code, "RECEIPT_PENDING");
    assert.equal(await contract.getBatchDigest(delayedReceipt.state.audit_key), delayedReceipt.state.payload_digest);
    workerProvider.getTransactionReceipt = getReceipt;
    assert.equal(await submitNextAudit(delayedReceipt, chain), "anchored");
    assert.equal(delayedReceipt.state.transaction_hash, delayedReceipt.state.submitted_hash);

    const wrongEvent = newPool("3");
    workerProvider.getTransactionReceipt = async hash => {
      const receipt = await getReceipt(hash);
      return receipt && new Proxy(receipt, {
        get(target, property) { return property === "logs" ? [] : Reflect.get(target, property, target); },
      });
    };
    assert.equal(await submitNextAudit(wrongEvent, chain), "failed");
    assert.equal(wrongEvent.state.error_code, "INVALID_RECEIPT");
    workerProvider.getTransactionReceipt = getReceipt;
    assert.equal(await contract.getBatchDigest(wrongEvent.state.audit_key), wrongEvent.state.payload_digest);

    const reverted = newPool("4");
    const prepare = chain.prepare.bind(chain);
    chain.prepare = async record => {
      const prepared = await prepare(record);
      const { Transaction } = await import("ethers");
      const tx = Transaction.from(prepared.raw);
      const raw = await writer.signTransaction({ to: tx.to, data: tx.data, value: 0n,
        chainId: tx.chainId, nonce: tx.nonce, type: 0, gasPrice: tx.gasPrice, gasLimit: 25000n });
      return { raw, hash: keccak256(raw) };
    };
    assert.equal(await submitNextAudit(reverted, chain), "failed");
    assert.equal(reverted.state.receipt_status, 0);
    assert.equal(reverted.state.error_code, "TRANSACTION_REVERTED");
    assert.equal(await contract.getBatchDigest(reverted.state.audit_key), ZeroHash);
    chain.prepare = prepare;
    // The administrator rotates to another writer after the original commitment.
    const replacement = Wallet.createRandom().connect(provider);
    await provider.send("hardhat_setBalance", [admin.address, "0x56BC75E2D63100000"]);
    const administrator = contract.connect(admin.connect(provider));
    const role = await contract.AUDIT_WRITER_ROLE();
    await (await administrator.grantRole(role, replacement.address)).wait();
    await (await administrator.revokeRole(role, writer.address)).wait();
    const rotated = makeChain({ ...config, writer: replacement.address }, replacement);
    const historical = memoryPool();
    assert.equal(await submitNextAudit(historical, rotated), "anchored");
    assert.equal(historical.state.writer_address, writer.address);
    assert.equal(historical.state.receipt_writer_address, writer.address);
    const priorPrepared = memoryPool({ ...pool.state, status: "pending" });
    assert.equal(await submitNextAudit(priorPrepared, rotated), "anchored");
    assert.equal(priorPrepared.state.submitted_hash, submitted);
    assert.equal(priorPrepared.state.writer_address, writer.address);
    assert.equal(priorPrepared.state.receipt_writer_address, writer.address);
    const alternativeRaw = await replacement.signTransaction({
      to: address, chainId: config.chainId, nonce: 0, type: 0, gasPrice: 1n, gasLimit: 100000n,
      data: contract.interface.encodeFunctionData("recordBatch", [snapshot.key, snapshot.digest]),
    });
    // A historical event proves the batch, but cannot settle the replacement writer's nonce.
    const alternatePrepared = memoryPool({ ...row(), signed_transaction: alternativeRaw,
      chain_id: pool.state.chain_id, genesis_hash: pool.state.genesis_hash, contract_address: address,
      runtime_hash: pool.state.runtime_hash, deployment_block: pool.state.deployment_block,
      submitted_hash: keccak256(alternativeRaw), writer_address: replacement.address });
    assert.equal(await submitNextAudit(alternatePrepared, rotated), "retry");
    assert.equal(alternatePrepared.state.error_code, "RECEIPT_PENDING");
    assert.equal(alternatePrepared.state.submitted_hash, keccak256(alternativeRaw));
    assert.equal(alternatePrepared.state.transaction_hash, undefined);
    assert.equal(alternatePrepared.state.writer_address, replacement.address);
    assert.equal(alternatePrepared.state.receipt_writer_address, undefined);
    console.log("Ephemeral receipt evidence", JSON.stringify({ hash: submitted, block: pool.state.block_number,
      blockHash: pool.state.block_hash, status: pool.state.receipt_status, gasUsed: pool.state.gas_used }));
  } finally {
    for (const chain of workers) chain.provider.destroy();
    provider.destroy();
    child.kill();
  }
});
