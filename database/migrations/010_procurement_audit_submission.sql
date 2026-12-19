BEGIN;

ALTER TABLE procurement_audit_outbox
    DROP CONSTRAINT procurement_audit_outbox_status_check,
    ADD CONSTRAINT procurement_audit_outbox_status_check CHECK (
        status IN ('pending', 'processing', 'retry', 'anchored', 'conflict', 'failed')
    ),
    ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    ADD COLUMN next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD COLUMN lease_until TIMESTAMPTZ,
    ADD COLUMN lease_generation BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN chain_id TEXT,
    ADD COLUMN genesis_hash TEXT,
    ADD COLUMN contract_address TEXT,
    ADD COLUMN writer_address TEXT,
    ADD COLUMN runtime_hash TEXT,
    ADD COLUMN deployment_block BIGINT,
    ADD COLUMN signed_transaction TEXT,
    ADD COLUMN submitted_hash TEXT,
    ADD COLUMN transaction_hash TEXT,
    ADD COLUMN receipt_writer_address TEXT,
    ADD COLUMN block_number BIGINT,
    ADD COLUMN block_hash TEXT,
    ADD COLUMN receipt_status INTEGER CHECK (receipt_status IN (0, 1)),
    ADD COLUMN gas_used NUMERIC(78,0),
    ADD COLUMN gas_price NUMERIC(78,0),
    ADD COLUMN error_code TEXT,
    ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD CONSTRAINT procurement_audit_lease CHECK ((status = 'processing') = (lease_until IS NOT NULL)),
    ADD CONSTRAINT procurement_audit_signed_pair CHECK ((signed_transaction IS NULL) = (submitted_hash IS NULL)),
    ADD CONSTRAINT procurement_audit_anchored_evidence CHECK (
        status <> 'anchored' OR (
            transaction_hash IS NOT NULL AND block_number IS NOT NULL AND block_hash IS NOT NULL
            AND receipt_status IS NOT NULL AND receipt_status = 1 AND receipt_writer_address IS NOT NULL
            AND gas_used IS NOT NULL AND gas_price IS NOT NULL
            AND chain_id IS NOT NULL AND genesis_hash IS NOT NULL AND contract_address IS NOT NULL
            AND writer_address IS NOT NULL AND runtime_hash IS NOT NULL AND deployment_block IS NOT NULL
        )
    );

CREATE INDEX procurement_audit_submission_queue
    ON procurement_audit_outbox (status, next_attempt_at, id);

CREATE TABLE procurement_audit_submission_history (
    id BIGSERIAL PRIMARY KEY,
    outbox_id BIGINT NOT NULL REFERENCES procurement_audit_outbox(id),
    attempt_number INTEGER NOT NULL,
    status TEXT NOT NULL,
    error_code TEXT,
    submitted_hash TEXT,
    transaction_hash TEXT,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE FUNCTION record_procurement_audit_submission_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO procurement_audit_submission_history
        (outbox_id, attempt_number, status, error_code, submitted_hash, transaction_hash)
    VALUES (NEW.id, NEW.attempt_count, NEW.status, NEW.error_code, NEW.submitted_hash, NEW.transaction_hash);
    RETURN NEW;
END;
$$;

CREATE TRIGGER procurement_audit_submission_history
    AFTER UPDATE ON procurement_audit_outbox
    FOR EACH ROW WHEN (
        OLD.status IS DISTINCT FROM NEW.status OR
        OLD.attempt_count IS DISTINCT FROM NEW.attempt_count OR
        OLD.submitted_hash IS DISTINCT FROM NEW.submitted_hash
    ) EXECUTE FUNCTION record_procurement_audit_submission_history();

CREATE FUNCTION protect_procurement_audit_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW.reputation_batch_id, NEW.dataset_namespace, NEW.payload_version, NEW.audit_key,
        NEW.canonical_payload, NEW.payload_digest, NEW.created_at)
       IS DISTINCT FROM
       (OLD.reputation_batch_id, OLD.dataset_namespace, OLD.payload_version, OLD.audit_key,
        OLD.canonical_payload, OLD.payload_digest, OLD.created_at) THEN
        RAISE EXCEPTION 'Procurement audit snapshot is immutable';
    END IF;
    IF OLD.submitted_hash IS NOT NULL AND
       (NEW.submitted_hash, NEW.signed_transaction, NEW.chain_id, NEW.genesis_hash,
        NEW.contract_address, NEW.writer_address, NEW.runtime_hash, NEW.deployment_block)
       IS DISTINCT FROM
       (OLD.submitted_hash, OLD.signed_transaction, OLD.chain_id, OLD.genesis_hash,
        OLD.contract_address, OLD.writer_address, OLD.runtime_hash, OLD.deployment_block) THEN
        RAISE EXCEPTION 'Prepared audit transaction is immutable';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER procurement_audit_snapshot_immutable
    BEFORE UPDATE ON procurement_audit_outbox
    FOR EACH ROW EXECUTE FUNCTION protect_procurement_audit_snapshot();

COMMIT;
