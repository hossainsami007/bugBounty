
-- Thesis: Supply Chain Management
-- Migration 008: Initial supply chain schema
-- Keeps existing capstone tables unchanged.

BEGIN;

-- 1. Supplier profiles
CREATE TABLE supplier_profiles (
    id BIGSERIAL PRIMARY KEY,

    participant_id BIGINT NOT NULL UNIQUE
        REFERENCES participants(id),

    supplier_name VARCHAR(200) NOT NULL,

    product_category VARCHAR(150) NOT NULL,

    available_capacity INTEGER NOT NULL DEFAULT 0
        CHECK (available_capacity >= 0),

    current_reputation NUMERIC(5,2) NOT NULL DEFAULT 50.00
        CHECK (current_reputation BETWEEN 0 AND 100),

    completed_batches INTEGER NOT NULL DEFAULT 0,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Purchase orders
CREATE TABLE purchase_orders (
    id BIGSERIAL PRIMARY KEY,

    buyer_id BIGINT NOT NULL
        REFERENCES participants(id),

    supplier_id BIGINT NOT NULL
        REFERENCES supplier_profiles(id),

    product_name VARCHAR(200) NOT NULL,

    quantity INTEGER NOT NULL
        CHECK (quantity > 0),

    expected_delivery_date DATE NOT NULL,

    status VARCHAR(20) NOT NULL DEFAULT 'created'
        CHECK (status IN (
            'created',
            'accepted',
            'delivered',
            'completed',
            'cancelled'
        )),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Reputation evaluation batches
CREATE TABLE reputation_batches (
    id BIGSERIAL PRIMARY KEY,

    supplier_id BIGINT NOT NULL
        REFERENCES supplier_profiles(id),

    batch_number INTEGER NOT NULL
        CHECK (batch_number > 0),

    order_count INTEGER NOT NULL
        CHECK (order_count > 0),

    batch_score NUMERIC(5,2) NOT NULL
        CHECK (batch_score BETWEEN 0 AND 100),

    previous_reputation NUMERIC(5,2) NOT NULL
        CHECK (previous_reputation BETWEEN 0 AND 100),

    updated_reputation NUMERIC(5,2) NOT NULL
        CHECK (updated_reputation BETWEEN 0 AND 100),

    evaluated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (supplier_id, batch_number)
);

-- 4. Verified order performance
CREATE TABLE order_performance (
    id BIGSERIAL PRIMARY KEY,

    order_id BIGINT NOT NULL UNIQUE
        REFERENCES purchase_orders(id),

    delivery_on_time BOOLEAN,
    quality_accepted BOOLEAN,
    quantity_accepted BOOLEAN,

    verification_status VARCHAR(20) NOT NULL
        DEFAULT 'pending'
        CHECK (verification_status IN (
            'pending',
            'verified',
            'disputed'
        )),

    performance_score NUMERIC(5,2)
        CHECK (performance_score BETWEEN 0 AND 100),

    reputation_batch_id BIGINT
        REFERENCES reputation_batches(id),

    verified_at TIMESTAMPTZ,

    CHECK (
        verification_status <> 'verified'
        OR (
            delivery_on_time IS NOT NULL
            AND quality_accepted IS NOT NULL
            AND quantity_accepted IS NOT NULL
            AND performance_score IS NOT NULL
            AND verified_at IS NOT NULL
        )
    )
);

CREATE INDEX idx_orders_buyer
    ON purchase_orders(buyer_id);

CREATE INDEX idx_orders_supplier
    ON purchase_orders(supplier_id);

CREATE INDEX idx_performance_batch
    ON order_performance(reputation_batch_id);

COMMIT;
