import { Contract, FetchRequest, Interface, JsonRpcProvider, Transaction, Wallet, ZeroAddress, ZeroHash, getAddress, id, keccak256 } from "ethers";
import type { Pool, PoolClient } from "pg";
import { canonicalBatch } from "./procurement-audit.ts";

const abi = [
  "function recordBatch(bytes32 auditKey, bytes32 digest)",
  "function getBatchDigest(bytes32 auditKey) view returns (bytes32)",
  "function hasRole(bytes32 role, address account) view returns (bool)",
  "event BatchRecorded(bytes32 indexed auditKey, bytes32 indexed digest, address indexed writer)",
];
const iface = new Interface(abi);
const writerRole = id("AUDIT_WRITER_ROLE");
const MAX_ATTEMPTS = 8;
const LEASE_SECONDS = 120;
const LOCK_ID = "801020260";

class AuditFailure extends Error {
  readonly code: string;
  readonly permanent: boolean;
  readonly conflict: boolean;
  readonly identity: boolean;
  constructor(code: string, permanent = false, conflict = false, identity = false) {
    super(code);
    this.code = code;
    this.permanent = permanent;
    this.conflict = conflict;
    this.identity = identity;
  }
}

function requireLoopbackRpc(rpc: string) {
  if (!/^https?:\/\/(?:127\.0\.0\.1|\[::1\])(?::[0-9]+)?(?:[/?]|$)/.test(rpc)) {
    throw new AuditFailure("INVALID_CONFIGURATION", true);
  }
  const url = new URL(rpc);
  if (!["127.0.0.1", "[::1]"].includes(url.hostname) || url.username || url.password || url.hash) {
    throw new AuditFailure("INVALID_CONFIGURATION", true);
  }
}

export function createAuditRpcRequest(rpc: string) {
  requireLoopbackRpc(rpc);
  const request = new FetchRequest(rpc);
  request.timeout = 15_000;
  const getUrl = FetchRequest.createGetUrlFunc();
  request.getUrlFunc = async (req, signal) => {
    requireLoopbackRpc(req.url);
    const response = await getUrl(req, signal);
    // ethers' redirect implementation creates a fresh request without our transport guard.
    if (response.statusCode >= 300 && response.statusCode < 400) {
      throw new AuditFailure("RPC_REDIRECT_REJECTED", false, false, true);
    }
    return response;
  };
  return request;
}

export type AuditConfig = {
  rpc: string;
  chainId: bigint;
  genesis: string;
  address: string;
  runtimeHash: string;
  deploymentBlock: number;
  writer: string;
};

export function loadAuditConfig(env: NodeJS.ProcessEnv): AuditConfig {
  function required(name: string) {
    const value = env[name];
    if (!value) throw new AuditFailure("INVALID_CONFIGURATION", true);
    return value;
  }
  const hex = (name: string) => {
    const value = required(name).toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(value) || value === ZeroHash) throw new AuditFailure("INVALID_CONFIGURATION", true);
    return value;
  };
  const rpc = required("PROCUREMENT_AUDIT_RPC_URL");
  requireLoopbackRpc(rpc);
  const chainText = required("PROCUREMENT_AUDIT_CHAIN_ID");
  const blockText = required("PROCUREMENT_AUDIT_DEPLOYMENT_BLOCK");
  if (!/^[1-9][0-9]*$/.test(chainText) || !/^[1-9][0-9]*$/.test(blockText)) {
    throw new AuditFailure("INVALID_CONFIGURATION", true);
  }
  const chainId = BigInt(chainText);
  const deploymentBlock = Number(blockText);
  if (chainId <= 0n || !Number.isSafeInteger(deploymentBlock) || deploymentBlock < 1) {
    throw new AuditFailure("INVALID_CONFIGURATION", true);
  }
  const address = getAddress(required("PROCUREMENT_AUDIT_CONTRACT_ADDRESS"));
  const writer = getAddress(required("PROCUREMENT_AUDIT_WRITER_ADDRESS"));
  if (address === ZeroAddress || writer === ZeroAddress) throw new AuditFailure("INVALID_CONFIGURATION", true);
  return { rpc, chainId, deploymentBlock,
    genesis: hex("PROCUREMENT_AUDIT_GENESIS_HASH"),
    runtimeHash: hex("PROCUREMENT_AUDIT_RUNTIME_HASH"),
    address, writer };
}

type Row = {
  id: string; reputation_batch_id: string; dataset_namespace: string; payload_version: number;
  audit_key: string; canonical_payload: string; payload_digest: string; attempt_count: number;
  lease_generation: string; signed_transaction: string | null; submitted_hash: string | null;
  error_code: string | null;
  chain_id: string | null; genesis_hash: string | null; contract_address: string | null;
  writer_address: string | null; runtime_hash: string | null; deployment_block: string | null;
};

export function validateStoredAudit(row: Pick<Row, "reputation_batch_id" | "dataset_namespace" | "payload_version" | "audit_key" | "canonical_payload" | "payload_digest">) {
  try {
    const parsed = JSON.parse(row.canonical_payload);
    const canonical = canonicalBatch(parsed);
    if (canonical.payload !== row.canonical_payload || canonical.digest !== row.payload_digest ||
        canonical.key !== row.audit_key || parsed.batch_id !== row.reputation_batch_id ||
        parsed.dataset_namespace !== row.dataset_namespace || parsed.version !== row.payload_version) {
      throw new Error();
    }
  } catch {
    throw new AuditFailure("INVALID_COMMITMENT", true);
  }
}

export class AuditChain {
  readonly config: AuditConfig;
  readonly provider: JsonRpcProvider;
  readonly wallet: Wallet;
  readonly contract: Contract;
  constructor(config: AuditConfig, privateKey: string) {
    this.config = config;
    this.provider = new JsonRpcProvider(createAuditRpcRequest(config.rpc), undefined, { batchMaxCount: 1, cacheTimeout: -1 });
    this.wallet = new Wallet(privateKey, this.provider);
    this.contract = new Contract(config.address, abi, this.provider);
  }

  async verify() {
    const { config, provider } = this;
    if (BigInt(await provider.send("eth_chainId", [])) !== config.chainId ||
        (await provider.getBlock(0))?.hash !== config.genesis) throw new AuditFailure("WRONG_CHAIN", false, false, true);
    const code = await provider.getCode(config.address);
    const deployedCode = await provider.getCode(config.address, config.deploymentBlock);
    if (code === "0x" || keccak256(code) !== config.runtimeHash || code !== deployedCode ||
        await provider.getCode(config.address, config.deploymentBlock - 1) !== "0x") {
      throw new AuditFailure("WRONG_CONTRACT", false, false, true);
    }
    if (this.wallet.address !== config.writer || !await this.contract.hasRole(writerRole, config.writer)) {
      throw new AuditFailure("UNAUTHORIZED_WRITER", false, false, true);
    }
  }

  async prepare(row: Row) {
    const nonce = await this.provider.getTransactionCount(this.config.writer, "latest");
    if (nonce !== await this.provider.getTransactionCount(this.config.writer, "pending")) {
      throw new AuditFailure("WRITER_NONCE_BUSY");
    }
    const tx = { to: this.config.address, data: iface.encodeFunctionData("recordBatch", [row.audit_key, row.payload_digest]),
      value: 0n, chainId: this.config.chainId, nonce };
    const gasPrice = (await this.provider.getFeeData()).gasPrice;
    if (gasPrice === null) throw new AuditFailure("GAS_PRICE_UNAVAILABLE");
    const gasLimit = await this.provider.estimateGas({ ...tx, from: this.config.writer });
    const raw = await this.wallet.signTransaction({ ...tx, type: 0, gasPrice, gasLimit });
    return { raw, hash: keccak256(raw) };
  }

  assertPrepared(row: Row) {
    try {
      const tx = Transaction.from(row.signed_transaction!);
      if (tx.hash === row.submitted_hash && tx.chainId === this.config.chainId &&
          tx.from === row.writer_address && tx.to === this.config.address && tx.value === 0n &&
          tx.data === iface.encodeFunctionData("recordBatch", [row.audit_key, row.payload_digest])) return;
    } catch {
      // Never propagate decoder errors, which can include transaction bytes.
    }
    throw new AuditFailure("INVALID_PREPARED_TRANSACTION", true);
  }

  async evidence(row: Row, hash: string) {
    const receipt = await this.provider.getTransactionReceipt(hash);
    if (!receipt) return null;
    const tx = await this.provider.getTransaction(hash);
    if (tx && hash === row.submitted_hash && row.signed_transaction &&
        tx.nonce !== Transaction.from(row.signed_transaction).nonce) {
      throw new AuditFailure("INVALID_RECEIPT", true);
    }
    const block = await this.provider.getBlock(receipt.blockNumber);
    if (!tx || tx.hash !== hash || receipt.hash !== hash || block?.hash !== receipt.blockHash ||
        tx.blockHash !== receipt.blockHash || tx.blockNumber !== receipt.blockNumber ||
        tx.chainId !== this.config.chainId || tx.to !== this.config.address ||
        tx.data !== iface.encodeFunctionData("recordBatch", [row.audit_key, row.payload_digest]) ||
        receipt.to !== this.config.address || receipt.from !== tx.from ||
        receipt.blockNumber < this.config.deploymentBlock) throw new AuditFailure("INVALID_RECEIPT", true);
    if (receipt.status === 0) {
      return { receipt, reverted: true };
    }
    const matched = receipt.logs.filter(log => log.address === this.config.address &&
      log.topics.length === 4 && log.topics[0] === iface.getEvent("BatchRecorded")!.topicHash &&
      log.topics[1] === row.audit_key && log.topics[2] === row.payload_digest &&
      log.topics[3] === "0x" + tx.from.slice(2).toLowerCase().padStart(64, "0") && log.data === "0x");
    if (receipt.status !== 1 || matched.length !== 1 ||
        await this.contract.getBatchDigest(row.audit_key) !== row.payload_digest) {
      throw new AuditFailure("INVALID_RECEIPT", true);
    }
    return { receipt, reverted: false };
  }
}

async function verifyIdentity(chain: AuditChain) {
  try {
    await chain.verify();
  } catch (error) {
    if (error instanceof AuditFailure && error.identity) throw error;
    throw new AuditFailure("IDENTITY_UNAVAILABLE", false, false, true);
  }
}

async function fenced(client: PoolClient, row: Row, assignments: string, parameters: unknown[] = []) {
  const result = await client.query(
    `UPDATE procurement_audit_outbox SET ${assignments}, updated_at=NOW()
      WHERE id=$1 AND lease_generation=$2 AND status='processing' AND lease_until > NOW()`,
    [row.id, row.lease_generation, ...parameters]);
  if (result.rowCount !== 1) throw new AuditFailure("LEASE_LOST");
}

function binding(config: AuditConfig) {
  return [String(config.chainId), config.genesis, config.address, config.writer,
    config.runtimeHash, String(config.deploymentBlock)];
}

async function processRow(client: PoolClient, chain: AuditChain, row: Row, recovery: boolean) {
  validateStoredAudit(row);
  await verifyIdentity(chain);
  const identity = binding(chain.config);
  // Reconciliation may use a different authorized writer, but never a different chain or contract.
  const originalWriter = row.writer_address;
  if (row.chain_id !== null && JSON.stringify(identity.filter((_, i) => i !== 3)) !== JSON.stringify([
    row.chain_id, row.genesis_hash, row.contract_address, row.runtime_hash, row.deployment_block,
  ])) throw new AuditFailure("CHAIN_BINDING_MISMATCH", false, false, true);
  if (recovery || row.signed_transaction !== null || row.submitted_hash !== null) {
    if (!row.submitted_hash || !row.signed_transaction || !row.chain_id || !originalWriter) {
      throw new AuditFailure("INVALID_PREPARED_TRANSACTION", true);
    }
    chain.assertPrepared(row);
  }
  const digest = await chain.contract.getBatchDigest(row.audit_key);
  if (digest !== ZeroHash && digest !== row.payload_digest) throw new AuditFailure("DIGEST_CONFLICT", true, true);
  let hash = row.submitted_hash;
  // A matching event proves the commitment, but cannot settle a prepared nonce.
  // Only rows without a persisted transaction can adopt historical evidence.
  if (!hash && digest === row.payload_digest) {
    const logs = await chain.provider.getLogs({ address: chain.config.address,
      topics: [iface.getEvent("BatchRecorded")!.topicHash, row.audit_key, row.payload_digest],
      fromBlock: chain.config.deploymentBlock, toBlock: "latest" });
    if (logs.length !== 1) throw new AuditFailure("COMMITMENT_EVIDENCE_UNAVAILABLE");
    hash = logs[0].transactionHash;
  } else if (!hash) {
    if (row.attempt_count > MAX_ATTEMPTS) throw new AuditFailure("ATTEMPTS_EXHAUSTED", true);
    const prepared = await chain.prepare(row);
    hash = prepared.hash;
    await fenced(client, row, `signed_transaction=$3, submitted_hash=$4, chain_id=$5,
      genesis_hash=$6, contract_address=$7, writer_address=$8, runtime_hash=$9, deployment_block=$10`,
    [prepared.raw, hash, ...identity]);
    row.signed_transaction = prepared.raw;
    row.submitted_hash = hash;
    row.writer_address = chain.config.writer;
    chain.assertPrepared(row);
  }
  if (!hash) throw new AuditFailure("INVALID_PREPARED_TRANSACTION", true);
  let result = await chain.evidence(row, hash);
  if (!result && !recovery && digest === ZeroHash) {
    if (row.writer_address !== chain.config.writer) {
      throw new AuditFailure("PREPARED_WRITER_MISMATCH", false, false, true);
    }
    if (row.attempt_count > MAX_ATTEMPTS) throw new AuditFailure("ATTEMPTS_EXHAUSTED", true);
    await verifyIdentity(chain);
    // Renew/fence immediately before sending the already persisted transaction.
    await fenced(client, row, "lease_until=NOW()+INTERVAL '120 seconds'");
    try {
      await chain.provider.broadcastTransaction(row.signed_transaction!);
    } catch {
      // The node may have accepted the bytes before the response was lost.
      // Only the identical signed transaction can be retried.
    }
    result = await chain.evidence(row, hash);
  }
  if (!result) throw new AuditFailure("RECEIPT_PENDING");
  await verifyIdentity(chain);
  const { receipt, reverted } = result;
  if (row.submitted_hash && (receipt.hash !== row.submitted_hash || receipt.from !== row.writer_address ||
      receipt.status !== (reverted ? 0 : 1))) {
    throw new AuditFailure("UNCONFIRMED_PREPARED_EVIDENCE");
  }
  // Preserve a prepared transaction's immutable signer binding. Receipt evidence
  // identifies the transaction actually mined, including a historical writer.
  identity[3] = originalWriter ?? row.writer_address ?? receipt.from;
  await fenced(client, row, `status=$3, lease_until=NULL, transaction_hash=$4, block_number=$5,
    block_hash=$6, receipt_status=$7, gas_used=$8, gas_price=$9, error_code=$10,
    chain_id=$11, genesis_hash=$12, contract_address=$13, writer_address=$14, runtime_hash=$15, deployment_block=$16,
    receipt_writer_address=$17`,
  [reverted ? "failed" : "anchored", hash, receipt.blockNumber, receipt.blockHash, receipt.status,
    String(receipt.gasUsed), String(receipt.gasPrice), reverted ? "TRANSACTION_REVERTED" : null, ...identity, receipt.from]);
  return reverted ? "failed" : "anchored";
}

/** One globally serialized claim per invocation. The writer must be exclusive to this database. */
export async function submitNextAudit(pool: Pool, chain: AuditChain): Promise<string> {
  return runWorker(pool, chain);
}

export async function reconcileAudit(pool: Pool, chain: AuditChain, id: string) {
  if (!/^[1-9]\d{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n) throw new Error("Invalid outbox ID");
  return runWorker(pool, chain, id);
}

const unresolved = "signed_transaction IS NOT NULL AND status <> 'anchored' AND receipt_status IS DISTINCT FROM 0";
const recovering = "status='processing' AND error_code IN ('RECOVER_FAILED','RECOVER_CONFLICT')";
const terminal = `status IN ('failed','conflict') OR (${recovering} AND lease_until<=NOW())`;

export async function auditHealth(pool: Pool | PoolClient) {
  const { rows: [counts] } = await pool.query(`
    WITH summary AS (
    SELECT count(*) FILTER (WHERE status='pending')::int AS pending,
      count(*) FILTER (WHERE status='retry')::int AS retryable,
      count(*) FILTER (WHERE status='processing' AND lease_until>NOW())::int AS processing,
      count(*) FILTER (WHERE status='processing' AND lease_until<=NOW())::int AS expired,
      count(*) FILTER (WHERE status='failed')::int AS failed,
      count(*) FILTER (WHERE status='conflict')::int AS conflicts,
      count(*) FILTER (WHERE ${unresolved})::int AS unresolved,
      min(id) FILTER (WHERE ${unresolved} AND (${terminal})) AS blocker,
      min(id) FILTER (WHERE ${unresolved}) AS prepared_id,
      min(next_attempt_at) FILTER (WHERE status='retry') AS next_retry,
      min(lease_until) FILTER (WHERE status='processing') AS earliest_lease,
      count(*) FILTER (WHERE ${unresolved} AND (${terminal}))::int AS blockers
    FROM procurement_audit_outbox)
    SELECT summary.*, o.status AS prepared_status, o.attempt_count AS prepared_attempts,
      CASE WHEN o.error_code IN ('RECEIPT_PENDING','ATTEMPTS_EXHAUSTED','DIGEST_CONFLICT',
        'INVALID_RECEIPT','INVALID_PREPARED_TRANSACTION','CHAIN_BINDING_MISMATCH',
        'INVALID_COMMITMENT','RPC_OR_DATABASE_FAILURE','UNCONFIRMED_PREPARED_EVIDENCE',
        'RECOVER_FAILED','RECOVER_CONFLICT') THEN o.error_code
        WHEN o.error_code IS NOT NULL THEN 'OTHER' END AS prepared_reason
    FROM summary LEFT JOIN procurement_audit_outbox o ON o.id=COALESCE(summary.blocker,summary.prepared_id)`);
  const state = counts.blocker ? "blocked" : counts.processing ? "processing" :
    counts.expired || counts.retryable ? "retryable" : counts.pending ? "pending" :
    counts.failed || counts.conflicts ? "attention" : "idle";
  return { state, ...counts };
}

async function runWorker(pool: Pool, chain: AuditChain, recoveryId?: string) {
  const client = await pool.connect();
  let locked = false;
  try {
    locked = (await client.query("SELECT pg_try_advisory_lock($1::bigint) AS locked", [LOCK_ID])).rows[0].locked;
    if (!locked) return "busy";
    try {
      await verifyIdentity(chain);
    } catch {
      return "blocked";
    }
    // A crashed recovery retains its mode across lease expiry. Only an explicit
    // reconciliation may reclaim it, even if the original failure was early.
    const { rows } = recoveryId ? await client.query<Row>(`
      UPDATE procurement_audit_outbox SET
        error_code=CASE WHEN status='conflict' THEN 'RECOVER_CONFLICT'
                        WHEN status='failed' THEN 'RECOVER_FAILED' ELSE error_code END,
        status='processing', lease_generation=lease_generation+1,
        lease_until=NOW()+($1*INTERVAL '1 second'), updated_at=NOW()
      WHERE id=$2 AND ${unresolved} AND (${terminal}) RETURNING *`, [LEASE_SECONDS, recoveryId])
      : await client.query<Row>(`
      WITH candidate AS (
        SELECT id FROM procurement_audit_outbox
        WHERE ((status IN ('pending','retry') AND next_attempt_at<=NOW()) OR
               (status='processing' AND lease_until<=NOW() AND NOT COALESCE((${recovering}),false)))
          AND (signed_transaction IS NOT NULL OR NOT EXISTS (
            SELECT 1 FROM procurement_audit_outbox WHERE ${unresolved}))
        ORDER BY (signed_transaction IS NOT NULL) DESC, id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE procurement_audit_outbox o SET status='processing', attempt_count=attempt_count+1,
        lease_generation=lease_generation+1, lease_until=NOW()+($1*INTERVAL '1 second'),
        error_code=NULL, updated_at=NOW() FROM candidate WHERE o.id=candidate.id RETURNING o.*`, [LEASE_SECONDS]);
    const row = rows[0];
    if (!row) {
      if (recoveryId) return "ineligible";
      return (await auditHealth(client)).state;
    }
    try {
      return await processRow(client, chain, row, !!recoveryId);
    } catch (error) {
      let failure = error instanceof AuditFailure ? error : new AuditFailure("RPC_OR_DATABASE_FAILURE");
      // A chain-dependent error may be caused by a changed or unavailable endpoint.
      // Recheck identity before recording a conflict, terminal failure, or consuming a retry.
      if (!failure.identity && !["INVALID_COMMITMENT", "INVALID_PREPARED_TRANSACTION", "LEASE_LOST"].includes(failure.code)) {
        try {
          await verifyIdentity(chain);
        } catch (identityError) {
          failure = identityError as AuditFailure;
        }
      }
      if (recoveryId) {
        const conflict = failure.conflict || row.error_code === "RECOVER_CONFLICT";
        await fenced(client, row, "status=$3, lease_until=NULL, error_code=$4",
          [conflict ? "conflict" : "failed", failure.code]);
        return conflict ? "conflict" : "unresolved";
      }
      if (failure.identity) {
        // Global identity outages do not consume the row's submission retry budget.
        await fenced(client, row, "status=$3, lease_until=NULL, error_code=$4, next_attempt_at=NOW()+($5*INTERVAL '1 second'), attempt_count=attempt_count-1",
          ["retry", failure.code, 30]);
        return "blocked";
      }
      const status = failure.conflict ? "conflict" :
        failure.permanent || row.attempt_count >= MAX_ATTEMPTS ? "failed" : "retry";
      await fenced(client, row, "status=$3, lease_until=NULL, error_code=$4, next_attempt_at=NOW()+($5*INTERVAL '1 second')",
        [status, failure.code, Math.min(300, 2 ** row.attempt_count)]);
      return status;
    }
  } finally {
    // Destroy the dedicated connection on exit; a session-level lock cannot
    // leak into the pool even if the database connection failed.
    client.release(true);
  }
}
