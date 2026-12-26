SELECT json_build_object(
 'tables',(SELECT count(*) FROM pg_tables WHERE schemaname='public'),
 'indexes',(SELECT count(*) FROM pg_indexes WHERE schemaname='public'),
 'constraints',(SELECT count(*) FROM pg_constraint WHERE connamespace='public'::regnamespace),
 'foreign_keys',(SELECT count(*) FROM pg_constraint WHERE connamespace='public'::regnamespace AND contype='f'),
 'invalid',(SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
   WHERE c.relnamespace='public'::regnamespace AND NOT (indisready AND indisvalid AND indislive)),
 'unvalidated',(SELECT count(*) FROM pg_constraint WHERE connamespace='public'::regnamespace AND NOT convalidated),
 'triggers',(SELECT count(*) FROM pg_trigger WHERE tgrelid='procurement_audit_outbox'::regclass
   AND NOT tgisinternal AND tgenabled='O' AND tgname IN ('procurement_audit_submission_history','procurement_audit_snapshot_immutable')),
 'live_wallet',EXISTS(SELECT FROM pg_index WHERE indrelid='participants'::regclass
   AND indexrelid='participants_offchain_unique_wallet'::regclass AND indisunique AND indpred IS NULL
   AND pg_get_indexdef(indexrelid,1,true) LIKE 'lower(%wallet_address%'),
 'legacy',to_regclass('public.participants_onchain_legacy') IS NOT NULL,
 'identity',EXISTS(SELECT FROM pg_constraint WHERE conrelid='purchase_orders'::regclass
   AND contype='u' AND pg_get_constraintdef(oid)='UNIQUE (buyer_id, request_id)'),
 'lifecycle',(SELECT count(*)=7 FROM information_schema.columns WHERE table_schema='public' AND
   ((table_name='purchase_orders' AND column_name IN ('accepted_at','delivered_at','cancelled_at','request_id'))
    OR (table_name='order_performance' AND column_name IN ('disputed_at','dispute_reason','resolution_note')))),
 'immutable',EXISTS(SELECT FROM pg_trigger WHERE tgrelid='procurement_audit_outbox'::regclass
   AND tgfoid='protect_procurement_audit_snapshot()'::regprocedure AND tgenabled='O'),
 'audit',EXISTS(SELECT FROM pg_constraint WHERE conrelid='procurement_audit_outbox'::regclass
    AND conname='procurement_audit_anchored_evidence' AND convalidated),
 'can_approve',has_column_privilege('demo_portal','participants','verified','UPDATE'),
 'pending_guard',EXISTS(SELECT FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
   WHERE t.tgrelid='public.participants'::regclass AND t.tgname='demo_pending_registration'
   AND t.tgenabled IN ('O','A') AND t.tgtype=7 AND t.tgqual IS NULL
   AND p.pronamespace='demo_ops'::regnamespace AND p.proname='require_pending_registration'
   AND p.proowner='demo_operator'::regrole)
   AND NOT has_column_privilege('demo_portal','participants','verified_at','UPDATE')
   AND NOT has_table_privilege('demo_portal','participants','DELETE')
   AND has_column_privilege('demo_portal','participants','updated_at','UPDATE')
   AND has_column_privilege('demo_portal','participants','verified','INSERT'),
 'synthetic_buyer_challenges',(SELECT count(*) FROM company_registration_challenges),
 'synthetic_supplier_challenges',(SELECT count(*) FROM tester_registration_challenges),
 'participants',(SELECT count(*) FROM participants),
 'orders',(SELECT count(*) FROM purchase_orders),
 'outbox',(SELECT count(*) FROM procurement_audit_outbox)
);
