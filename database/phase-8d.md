# Phase 8D implementation report | 18 December 2026

**Blockchain-Based Supply Chain Management Using Reputation-Driven Supplier Selection**

Every new complete batch processed by the reputation service now creates one pending PostgreSQL commitment in the buyer's transaction. All evidence below comes from synthetic functional tests. No Besu deployment, submission, receipt or on-chain verification occurred. These checks do not measure research outcomes, consensus performance or supplier selection quality.

## Baseline and final Git inventory

Before edits, Get-Location and Git status, branch, log and remotes matched the requested baseline. The clean checkout at `D:\Thesis\bugBounty` was on `thesis/supply-chain-setup`, up to date with origin at `08fef1a`. Origin fetch and push both used `https://github.com/hossainsami007/bugBounty.git`.

The branch and HEAD remain unchanged. The following working-tree changes are unstaged and uncommitted.

| Git | Repository path | Purpose |
|---|---|---|
| M | frontend/src/lib/supplier-reputation.ts | Return the inserted ID and actual numeric alpha, enqueue inside the existing loop |
| M | frontend/tests/order-server.mjs | Synthetic namespace, optional pre-migration fixture and migration 009 |
| M | frontend/tsconfig.json | Allow explicit .ts imports under noEmit so the same module runs in Node tests and Next |
| ?? | database/migrations/009_procurement_audit_outbox.sql | Add the outbox |
| ?? | database/phase-8d.md | This report and reproduction instructions |
| ?? | frontend/src/lib/procurement-audit.ts | Validate, serialize, hash and insert |
| ?? | frontend/tests/procurement-audit.mjs | Canonicalization and known answers |
| ?? | frontend/tests/procurement-outbox.mjs | PostgreSQL and buyer verification tests |

## Local setup and migration

Use a local synthetic database with the participant prerequisites and migration 008 already applied. Pause batch writers during cutover. From the repository root, apply 009 once using a local test connection. The example assumes a local database named thesis_synthetic and an existing local login.

```powershell
psql -X -h 127.0.0.1 -d thesis_synthetic -v ON_ERROR_STOP=1 -f database/migrations/009_procurement_audit_outbox.sql
$env:PROCUREMENT_DATASET_NAMESPACE = 'synthetic-test-v1'
Set-Location frontend
npm run dev
```

Set this server-side variable for every writer before starting Next. Use 1–64 lowercase ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit. Keep the same value across restarts and restores of the same dataset. Give independent datasets distinct names, including independent forks that could reuse IDs. There is no automatic default or registry to detect configuration drift. Validation occurs when a complete batch is enqueued. A missing or invalid value aborts that transaction. Incomplete batches need no snapshot.

Migration 009 wraps one CREATE TABLE in BEGIN/COMMIT. The table has a BIGSERIAL primary key, a unique non-null BIGINT foreign key to reputation_batches.id, validated namespace, integer payload_version fixed to 1, nonempty canonical_payload TEXT, unique audit_key, payload_digest, status restricted to pending, and created_at TIMESTAMPTZ defaulting to NOW(). Both commitments require lowercase 0x plus 64 hexadecimal digits and reject zero. All fields are required. TEXT retains the original compact string without JSONB normalization. Use UTF-8 when reading and hashing.

No existing rows are changed. A left join identifies coverage gaps.

```sql
SELECT b.id, b.supplier_id, b.batch_number
FROM reputation_batches b
LEFT JOIN procurement_audit_outbox a ON a.reputation_batch_id = b.id
WHERE a.id IS NULL ORDER BY b.id;
```

Record this list at cutover. Earlier batches lack trustworthy historical alpha in migration 008 and remain uncovered. An absent row alone cannot prove age. Investigate new gaps, including direct SQL writes or old application versions bypassing the processor. Never infer old parameters from current defaults.

## Canonical v1 and actual execution sample

The following single line is the exact stored payload from the disposable PostgreSQL test, excluding the Markdown line ending. The fixture used a custom one-order batch. Sequence gaps from failed transactions and concurrent allocation can change IDs on a fresh run.

```json
{"version":1,"dataset_namespace":"synthetic-test-v1","batch_id":"8","supplier_id":"3","batch_number":1,"order_count":1,"batch_score":"0.00","previous_reputation":"50.00","updated_reputation":"12.50","parameters":{"k":1,"alpha":"0.25"},"records":[{"id":"6","order_id":"7","delivery_on_time":false,"quality_accepted":false,"quantity_accepted":false,"performance_score":"0.00","verified_at":"2025-01-01T00:00:00.123456Z"}]}
```

| Value | Observed result |
|---|---|
| Key preimage | `["ProcurementAudit",1,"synthetic-test-v1","8"]` |
| Audit key | `0x06b0f156ecde1b61203074a4e6a690d263097dc7a109a83e6f42673073d61913` |
| Payload digest | `0xc78c142b86d73cd9fa5aef0d99f4511341dd0f2b2c49a005fc659c8ddde843ba` |

The example defines field order at every level. Strict Zod objects rebuild input in that order and reject additional or missing fields. Compact JSON.stringify emits UTF-8 input for ethers toUtf8Bytes, without spaces, BOM or trailing newline. No names, account credentials, wallet addresses or session data enter the payload.

- Version, batch number, order count and k are JSON integers. Counts are positive PostgreSQL integers. Batch, supplier, performance and order IDs are positive BIGINT decimal strings without leading zeros. The record id identifies order_performance.id.
- Batch score, previous and updated reputation and individual scores are strings in [0,100] with exactly two decimal places. The serializer pads shorter decimal inputs and rejects excess precision. PostgreSQL returns stored NUMERIC(5,2) values as text. JavaScript never converts these strings to floating point.
- The processor captures k from this invocation and alpha from the same PostgreSQL numeric bind used in the existing equation. Alpha is a plain decimal string strictly between zero and one, with trailing fractional zeros removed. The default k remains 3 and alpha remains 0.5.
- Each verified record includes three JSON booleans. The count must equal both k and the array length. Performance IDs and order IDs must each be unique. SQL formats verified_at in UTC before the driver can truncate microseconds. The format is YYYY-MM-DDTHH:mm:ss.ffffffZ, years 0001–9999. Sort ascending by this fixed-width timestamp, then by numeric performance ID using digit length and ASCII comparison. No locale-sensitive comparison or JavaScript Date conversion is involved.
- Digest = ethers keccak256(toUtf8Bytes(canonical_payload)). The existing ethers dependency implements Ethereum Keccak-256. Empty-message and abc known answers distinguish it from SHA3-256.
- Key = the same hash over compact JSON of the ordered array ["ProcurementAudit",1,dataset_namespace,batch_id]. The domain and identity version are fixed independently of future payload changes. JSON boundaries prevent concatenation ambiguity. The primary key uniquely identifies a batch inside its dataset. Altering performance changes the digest while preserving identity.

## Atomicity and limits

Buyer verification begins a transaction on one pooled client. The existing supplier FOR NO KEY UPDATE lock serializes processors under READ COMMITTED. Each iteration locks eligible unbatched performance rows in verification time and ID order, inserts a batch only at k, links the rows and advances reputation and completed_batches. The next statements on that client read the persisted batch and its verified, completed, supplier-matched members. A plain INSERT follows validation and hashing before the next iteration or commit.

An error propagates to the caller's rollback, including all earlier batches in the transaction and any buyer decision. No conflict is ignored or overwritten. A retry after rollback can process the eligible rows again. A retry after commit sees linked records and skips them. The application never updates a snapshot when profiles or scores change. Privileged SQL users can still change database contents. Database checks enforce format and uniqueness, while the application computes the hash. There is no worker, retry schedule, receipt tracking or external proof of immutability.

## Tests and reproduction

Use installed root and frontend dependencies, Node 24+ and Docker with postgres:17. Stop other Next development servers. The integration harness creates its own loopback-only PostgreSQL container per suite, applies 008 and 009 and removes the container on exit. Run sequentially from the repository root. No manual database setup is needed for these tests.

```powershell
.\node_modules\.bin\hardhat.cmd test --network hardhat --no-compile test/ProcurementAudit.test.ts
.\node_modules\.bin\tsc.cmd --noEmit
Set-Location frontend
node --test tests/procurement-audit.mjs
node tests/procurement-outbox.mjs
node tests/supplier-orders.mjs
node tests/buyer-orders.mjs
node tests/supplier-reputation.mjs
node tests/supplier-selection.mjs
.\node_modules\.bin\tsc.cmd --noEmit --incremental false
.\node_modules\.bin\eslint.cmd src/lib/procurement-audit.ts src/lib/supplier-reputation.ts tests/order-server.mjs tests/procurement-audit.mjs tests/procurement-outbox.mjs
```

Hardhat used existing compiled artifacts on its ephemeral local network. On a fresh checkout compile locally first with npm run compile. The Solidity source, scoring, ranking, consensus and dependencies are unchanged.

| Executed check | Observed result |
|---|---|
| Canonical tests | 6 passed, 0 failed. Includes stored example, known answers, reversed fields and records, large IDs, microseconds, two locale/timezone environments, invalid data and identity separation |
| Outbox integration | Exit 0. Test-only CHECK(false) caused HTTP 500 with unchanged profile, membership, order and batch state. Retry returned 200. Four pending rows covered four new batches across two suppliers. One pre-009 batch and its linked record remained uncovered and intact |
| Outbox constraints | Duplicate key with different digest and duplicate batch rejected with 23505, invalid reference with 23503, zero or malformed commitments with 23514 |
| Phase 4 supplier orders | Exit 0, including authorization, isolation and concurrent transitions |
| Phase 5 buyer orders | Exit 0, including disputes, rollback, all eight indicator combinations and duplicate protection |
| Phase 6 supplier reputation | Exit 0, including eligibility, concurrent verification, backlog, custom parameters and boundaries |
| Phase 7 supplier selection | Exit 0, including ranking, filters, stale eligibility and updated ranking after three procurements |
| Phase 8C ProcurementAudit | 13 passing on local Hardhat |
| Root and frontend TypeScript | Both exited 0 |
| ESLint | All five changed TS and MJS files passed with exit 0 |

Node 26.13.1 emitted a module-type warning when loading TypeScript directly. Tests completed successfully. The example is pinned in the unit suite for byte-level compatibility. These results establish local functional behavior only. Phase 8E remains pending.
