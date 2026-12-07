-- =============================================================================
-- ROLLBACK 03: Rollback HKD sessions/credentials & helper RPCs
-- Note: Bcrypt hashes cannot be reversed back to plaintext; restore full DB
-- from /root/vgvina_db_backups/vgvina_pre_round2_20261207.dump if needed.
-- =============================================================================

BEGIN;

DROP FUNCTION IF EXISTS hkd.register_hkd_user(TEXT, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS hkd.change_hkd_own_password(TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS hkd.set_hkd_user_password(TEXT, BIGINT, TEXT);
DROP FUNCTION IF EXISTS hkd.logout_hkd_session(TEXT);
DROP FUNCTION IF EXISTS hkd.verify_hkd_session(TEXT);
DROP FUNCTION IF EXISTS hkd.verify_hkd_login(TEXT, TEXT);

DROP FUNCTION IF EXISTS public.register_pending_user(TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.check_username_available(TEXT);
DROP FUNCTION IF EXISTS public.resolve_login_email(TEXT);

DROP TABLE IF EXISTS hkd.vgvina_sessions;
DROP TABLE IF EXISTS hkd.vgvina_user_credentials;

COMMIT;
NOTIFY pgrst, 'reload schema';
