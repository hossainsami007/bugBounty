-- 001's participants_unique_wallet stays on participants_onchain_legacy
-- after 002 renames the table. Repair the live table without changing history.
BEGIN;

-- Block registration writes between the duplicate check and index creation.
-- Ordinary reads can continue. Run during a quiet registration window.
LOCK TABLE public.participants IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
    conflicting_groups bigint;
BEGIN
    SELECT count(*) INTO conflicting_groups
    FROM (
        SELECT lower(wallet_address)
        FROM public.participants
        GROUP BY lower(wallet_address)
        HAVING count(*) > 1
    ) AS duplicates;

    IF conflicting_groups > 0 THEN
        RAISE EXCEPTION 'Wallet uniqueness repair blocked: % conflicting participant group(s).',
            conflicting_groups
            USING ERRCODE = '23505',
                  HINT = 'Review the conflicting participant IDs and their references before retrying. No rows were changed.';
    END IF;
END
$$;

-- Local installations using the corrected variant of 002 already use this name.
CREATE UNIQUE INDEX IF NOT EXISTS participants_offchain_unique_wallet
    ON public.participants (lower(wallet_address));

-- IF NOT EXISTS alone says nothing about the table, predicate or index keys.
-- Refuse a collision with a stale, partial or otherwise unsuitable index.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        JOIN pg_class c ON c.oid = i.indexrelid
        JOIN pg_am am ON am.oid = c.relam
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attname = 'wallet_address'
        WHERE i.indrelid = 'public.participants'::regclass
          AND i.indexrelid = 'public.participants_offchain_unique_wallet'::regclass
          AND i.indisunique AND i.indisvalid AND i.indisready AND i.indislive AND i.indimmediate
          AND i.indnkeyatts = 1 AND i.indpred IS NULL AND am.amname = 'btree'
          AND i.indcollation[0] = a.attcollation
          AND pg_get_indexdef(i.indexrelid, 1, true) IN
              ('lower(wallet_address::text)', 'lower(wallet_address)', 'lower((wallet_address)::text)')
    ) THEN
        RAISE EXCEPTION 'Live participant wallet index is missing or has an unexpected definition.';
    END IF;
END
$$;

COMMIT;
