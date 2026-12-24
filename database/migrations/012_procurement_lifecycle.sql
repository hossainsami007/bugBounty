BEGIN;

-- Legacy orders and synthetic SQL fixtures have no client request identity.
ALTER TABLE purchase_orders
    ADD COLUMN request_id UUID,
    ADD CONSTRAINT purchase_orders_buyer_request UNIQUE (buyer_id, request_id),
    ADD COLUMN accepted_at TIMESTAMPTZ,
    ADD COLUMN delivered_at TIMESTAMPTZ,
    ADD COLUMN cancelled_at TIMESTAMPTZ;

ALTER TABLE order_performance
    ADD COLUMN dispute_reason VARCHAR(1000) CHECK (length(trim(dispute_reason)) > 0),
    ADD COLUMN disputed_at TIMESTAMPTZ,
    ADD COLUMN resolution_note VARCHAR(1000) CHECK (length(trim(resolution_note)) > 0),
    ADD CONSTRAINT resolution_requires_verification CHECK (
        resolution_note IS NULL OR (verification_status = 'verified' AND verified_at IS NOT NULL)
    );

COMMIT;
