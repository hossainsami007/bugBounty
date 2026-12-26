import { isAddress, ZeroAddress, ZeroHash } from "ethers";
import { canonicalBatch } from "./procurement-audit.ts";

const submissions = ["pending", "processing", "retry", "anchored", "failed", "conflict"] as const;
type Submission = typeof submissions[number];
type StoredBatch = {
  batch_id: string;
  supplier_id: string;
  batch_number: number;
  order_count: number;
  batch_score: string;
  previous_reputation: string;
  updated_reputation: string;
};

export type EvidenceRow = {
  resource: string | null;
  waiting: "awaiting_batch" | "awaiting_verification" | "disputed" | "cancelled";
  batch: StoredBatch | null;
  members: unknown[];
  status: Submission | null;
  dataset_namespace: string;
  payload_version: number;
  canonical_payload: string;
  payload_digest: string;
  audit_key: string;
  attempt_count: number;
  submitted_hash: string | null;
  transaction_hash: string | null;
  receipt_status: number | null;
  block_number: string | null;
  block_hash: string | null;
  chain_id: string | null;
  contract_address: string | null;
  genesis_hash: string | null;
  runtime_hash: string | null;
  writer_address: string | null;
  receipt_writer_address: string | null;
  deployment_block: string | null;
  gas_used: string | null;
  gas_price: string | null;
  history: { status: string; attempt_number: number; recorded_at: string }[];
};

function hash(value: string | null) {
  return value && /^0x[0-9a-f]{64}$/i.test(value) && value.toLowerCase() !== ZeroHash ? value : null;
}
function address(value: string | null) {
  return value && isAddress(value) && value !== ZeroAddress ? value : null;
}
function positive(value: string | null) {
  return value && /^[1-9]\d{0,77}$/.test(value) ? value : null;
}

function checkSnapshot(row: EvidenceRow) {
  // Never hash the API projection. Preserve the full snapshot and microsecond
  // timestamps on the server, including the parameters in effect at evaluation.
  try {
    const data = JSON.parse(row.canonical_payload);
    const stored = canonicalBatch(data);
    if (stored.payload !== row.canonical_payload || stored.key !== row.audit_key ||
        stored.digest !== row.payload_digest || data.dataset_namespace !== row.dataset_namespace ||
        data.version !== row.payload_version || data.batch_id !== row.batch?.batch_id) {
      return { state: "mismatch", recomputedDigest: stored.digest } as const;
    }
    // Check the relational link too. A correctly hashed snapshot of a different
    // supplier or set of orders is not evidence for the authorized resource.
    const linked = canonicalBatch({
      version: row.payload_version, dataset_namespace: row.dataset_namespace, ...row.batch,
      parameters: data.parameters, records: row.members,
    });
    return { state: linked.payload === stored.payload ? "match" : "inconsistent_batch",
      recomputedDigest: stored.digest } as const;
  } catch {
    return { state: "invalid", recomputedDigest: null } as const;
  }
}

function storedReceipt(row: EvidenceRow) {
  const transactionHash = hash(row.transaction_hash);
  const blockHash = hash(row.block_hash);
  const blockNumber = positive(row.block_number);
  const deployment = positive(row.deployment_block);
  const chainId = positive(row.chain_id);
  const contract = address(row.contract_address);
  const status = row.receipt_status;
  const fields = [row.transaction_hash, row.block_hash, row.block_number, status,
    row.receipt_writer_address, row.gas_used, row.gas_price];
  const writer = address(row.receipt_writer_address);
  const complete = transactionHash && blockHash && blockNumber && deployment &&
    BigInt(blockNumber) >= BigInt(deployment) && chainId && contract &&
    hash(row.genesis_hash) && hash(row.runtime_hash) && writer && writer === address(row.writer_address) &&
    positive(row.gas_used) && /^(0|[1-9]\d{0,77})$/.test(row.gas_price ?? "") &&
    (row.submitted_hash === null || row.submitted_hash === transactionHash);
  let state: "missing" | "inconsistent" | "stored_success" | "stored_revert" = "inconsistent";
  if (fields.every(value => value === null)) state = "missing";
  else if (complete && status === 1 && row.status === "anchored") state = "stored_success";
  else if (complete && status === 0 && row.status === "failed") state = "stored_revert";
  return { state, transactionHash, blockNumber, blockHash, chainId, contract,
    status: status === 0 || status === 1 ? status : null };
}

// Deliberately construct the public response. No row spreads, raw errors,
// wallet signing data, RPC settings or individual batch members leave the server.
export function evidenceRecord(role: "buyer" | "supplier", row: EvidenceRow) {
  const state: EvidenceRow["waiting"] | Submission | "missing_record" = !row.batch ? row.waiting : row.status ?? "missing_record";
  return {
    format: "procurement-evidence-v1",
    scope: role === "buyer" ? "buyer_order" : "supplier_batch",
    orderId: role === "buyer" ? row.resource : null,
    batchId: row.batch?.batch_id ?? null,
    batchNumber: row.batch?.batch_number ?? null,
    state,
    recordedDigest: hash(row.payload_digest),
    publicCommitmentKey: hash(row.audit_key),
    snapshot: row.status ? checkSnapshot(row) : null,
    receipt: row.status ? storedReceipt(row) : null,
    attempts: row.status ? row.attempt_count : null,
    history: row.history.map(event => ({
      status: submissions.find(value => value === event.status) ?? "unknown",
      attempt: event.attempt_number, time: event.recorded_at,
    })),
    liveVerification: "not_performed",
    checkedAt: new Date().toISOString(),
    limitations: "Local Keccak-256 compares the canonical snapshot with the stored commitment and linked batch. Receipt fields are stored worker evidence. A local match alone does not prove blockchain anchoring. No live chain check was made. This summary is not a standalone proof of order inclusion or the truth of physical delivery, quality or quantity assessments.",
  };
}

export type AuditEvidence = ReturnType<typeof evidenceRecord>;
