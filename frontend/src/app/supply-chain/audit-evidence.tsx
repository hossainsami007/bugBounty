"use client";

import { useState } from "react";
import type { AuditEvidence } from "@/lib/procurement-evidence";

const states = {
  awaiting_verification: "Awaiting buyer verification",
  cancelled: "Cancelled · excluded from evaluation",
  disputed: "Dispute open · excluded from evaluation",
  awaiting_batch: "Verified · awaiting batch evaluation",
  missing_record: "No audit record for this batch",
  pending: "Pending submission",
  processing: "Processing submission",
  retry: "Retry pending · worker will recheck",
  anchored: "Worker recorded an anchor",
  failed: "Submission failed",
  conflict: "Conflicting commitment or receipt",
};
const integrity = {
  match: "Match · canonical snapshot, digest, key and linked batch agree",
  mismatch: "Mismatch · the stored commitment or canonical encoding differs",
  invalid: "Invalid snapshot or linked records · integrity could not be established",
  inconsistent_batch: "Mismatch · snapshot differs from the linked batch",
};
const receipts = {
  missing: "No receipt evidence stored",
  inconsistent: "Incomplete or inconsistent receipt evidence",
  stored_success: "Stored worker evidence · successful receipt",
  stored_revert: "Stored worker evidence · reverted transaction",
};

export function EvidenceSummary({ record }: { record: AuditEvidence }) {
  const { snapshot, receipt } = record;
  const warning = (snapshot && snapshot.state !== "match") ||
    receipt?.state === "inconsistent" || (record.state === "anchored" && receipt?.state !== "stored_success");
  return <div className="grid min-w-0 gap-3 text-sm [overflow-wrap:anywhere]">
    {record.orderId && <p>Purchase order #{record.orderId}</p>}
    <p><strong>Submission status</strong> · {states[record.state]}</p>
    {warning && <p className="registration-error" role="alert">
      Evidence incomplete or inconsistent. Do not rely on this record as proof of anchoring.
    </p>}
    <dl className="grid gap-2">
      {record.batchId && <><dt>Reputation batch</dt><dd>#{record.batchNumber} · ID {record.batchId}</dd></>}
      <dt>Local snapshot check</dt><dd>{snapshot ? integrity[snapshot.state] : "Unavailable · no stored snapshot"}</dd>
      {snapshot && <>
        <dt>Recorded digest · Keccak-256</dt><dd>{record.recordedDigest ?? "Unavailable"}</dd>
        <dt>Recomputed digest</dt><dd>{snapshot.recomputedDigest ?? "Could not recompute"}</dd>
        <dt>Public commitment key</dt><dd>{record.publicCommitmentKey ?? "Unavailable"}</dd>
        <dt>Submission attempts</dt><dd>{record.attempts}</dd>
      </>}
      <dt>Stored receipt evidence</dt><dd>{receipt ? receipts[receipt.state] : "Unavailable"}</dd>
      {receipt && <>
        <dt>Receipt status</dt><dd>{receipt.status ?? "Not recorded"}</dd>
        {receipt.transactionHash && <><dt>Mined transaction</dt><dd>{receipt.transactionHash}</dd></>}
        {receipt.blockNumber && <><dt>Inclusion block</dt><dd>{receipt.blockNumber}</dd></>}
        {receipt.blockHash && <><dt>Block hash</dt><dd>{receipt.blockHash}</dd></>}
        {receipt.chainId && <><dt>Chain ID</dt><dd>{receipt.chainId}</dd></>}
        {receipt.contract && <><dt>Contract</dt><dd>{receipt.contract}</dd></>}
      </>}
    </dl>
    <p><strong>Live network check</strong> · Not performed</p>
    {record.history.length > 0 && <details>
      <summary className="cursor-pointer">Recent submission changes (up to 12, newest first)</summary>
      <ul>{record.history.map((event, index) =>
        <li key={index}>Attempt {event.attempt} · {event.status} · {new Date(event.time).toLocaleString()}</li>)}</ul>
    </details>}
    <p>Local check: {new Date(record.checkedAt).toLocaleString()}</p>
    <p>{record.limitations}</p>
  </div>;
}

export default function AuditEvidencePanel({ role, id }: {
  role: "buyer" | "supplier"; id: string;
}) {
  const path = "/api/supply-chain/audit/" + role + "/" + id;
  const [record, setRecord] = useState<AuditEvidence | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  async function check() {
    if (loading) return;
    setLoading(true);
    setRecord(null);
    setError("");
    try {
      const response = await fetch(path, { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) {
        setError(response.status === 401 || response.status === 403
          ? "Access unavailable. Sign in again with the authorized wallet."
          : "Audit evidence unavailable. Check the order or batch and retry.");
        return;
      }
      const data = await response.json();
      if (!data.success || !data.evidence) throw new Error();
      setRecord(data.evidence);
    } catch {
      setError("Could not reach the evidence service. Please retry.");
    } finally {
      setLoading(false);
    }
  }
  return <section className="my-4 min-w-0 border-t border-stone-300 pt-3 text-sm" aria-label="Procurement audit">
    <button type="button" className="font-semibold underline" disabled={loading} onClick={check}>
      {loading ? "Checking stored evidence…" : record ? "Recheck local evidence" : "Inspect blockchain audit evidence"}
    </button>
    {error && <p role="alert">{error}</p>}
    {record && <div aria-live="polite" className="mt-3">
      <EvidenceSummary record={record} />
      <a className="mt-3 inline-block underline" href={path + "?download=1"} download>
        Download current evidence (JSON)
      </a>
    </div>}
  </section>;
}
