-- =============================================================================
-- ROLLBACK 02b: Restore HKD trigger helper removal
-- Full exact pre-migration restore is available in /root/vgvina_db_backups/vgvina_pre_round2_20261207.dump
-- =============================================================================
BEGIN;
DROP FUNCTION IF EXISTS hkd.get_return_inventory_sign(UUID);
COMMIT;
