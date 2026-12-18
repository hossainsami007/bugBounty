-- Phase 8D: new batches only. Historical alpha values are unknown.
BEGIN;

CREATE TABLE procurement_audit_outbox (
    id BIGSERIAL PRIMARY KEY,
    reputation_batch_id BIGINT NOT NULL UNIQUE REFERENCES reputation_batches(id),
    dataset_namespace TEXT NOT NULL
        CHECK (dataset_namespace COLLATE "C" ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
    payload_version INTEGER NOT NULL CHECK (payload_version = 1),
    audit_key TEXT NOT NULL UNIQUE,
    canonical_payload TEXT NOT NULL CHECK (length(canonical_payload) > 0),
    payload_digest TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status = 'pending'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (audit_key COLLATE "C" ~ '^0x[0-9a-f]{64}$' AND audit_key <> '0x' || repeat('0', 64)),
    CHECK (payload_digest COLLATE "C" ~ '^0x[0-9a-f]{64}$' AND payload_digest <> '0x' || repeat('0', 64))
);

COMMIT;
