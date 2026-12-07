-- =============================================================================
-- Migration 08 (Round 6):
-- 1. S1: Harden SECURITY DEFINER RPCs (adjust_account_balance, legacy helpers,
--        revoke cross-tenant hkd.admin_create_user / admin_reset_password_via_email)
-- 2. S2: Revoke active HKD sessions on password reset/change or user deactivation
-- 3. S3: Fix hkd.audit_log_changes() to record hkd.current_hkd_user_id()
-- 4. S4: Fix hkd.admin_delete_user() to clean vgvina_partner_transfers & assignees
-- 5. A3: Add `discount NUMERIC NOT NULL DEFAULT 0` to sales & purchase orders (0 drift)
-- 6. A4: Add `initial_balance NUMERIC NOT NULL DEFAULT 0` to vgvina_accounts and
--        backfill exact opening anchor (`balance - net_flow`) without altering `balance`
-- 7. P4: Add missing Foreign Key B-Tree indexes on public & hkd tables
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. S1: Harden adjust_account_balance in BOTH public & hkd schemas
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.adjust_account_balance(p_account_id uuid, p_delta numeric)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_new_balance NUMERIC;
BEGIN
    IF COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role'
       AND session_user NOT IN ('postgres', 'supabase_admin')
       AND NOT public.is_active_vgvina_user() THEN
        RAISE EXCEPTION 'Access denied. Active user session required.';
    END IF;

    IF p_account_id IS NULL THEN
        RETURN NULL;
    END IF;

    UPDATE public.vgvina_accounts
    SET balance = COALESCE(balance, 0) + COALESCE(p_delta, 0)
    WHERE id = p_account_id
    RETURNING balance INTO v_new_balance;

    RETURN v_new_balance;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.adjust_account_balance(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adjust_account_balance(uuid, numeric) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION hkd.adjust_account_balance(p_account_id uuid, p_delta numeric)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'hkd', 'public'
AS $function$
DECLARE
    v_new_balance NUMERIC;
BEGIN
    IF COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role'
       AND session_user NOT IN ('postgres', 'supabase_admin')
       AND NOT hkd.is_active_hkd_user() THEN
        RAISE EXCEPTION 'Access denied. Active HKD session required.';
    END IF;

    IF p_account_id IS NULL THEN
        RETURN NULL;
    END IF;

    UPDATE hkd.vgvina_accounts
    SET balance = COALESCE(balance, 0) + COALESCE(p_delta, 0)
    WHERE id = p_account_id
    RETURNING balance INTO v_new_balance;

    RETURN v_new_balance;
END;
$function$;

REVOKE EXECUTE ON FUNCTION hkd.adjust_account_balance(uuid, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hkd.adjust_account_balance(uuid, numeric) TO anon, authenticated, service_role;

-- Harden search_path and revoke anonymous EXECUTE on unused/cross-tenant SECURITY DEFINER functions
ALTER FUNCTION public.has_permission(bigint, text, text) SET search_path = public;
ALTER FUNCTION public.has_facility_access(bigint, uuid) SET search_path = public;
ALTER FUNCTION public.get_user_facilities(bigint) SET search_path = public;
ALTER FUNCTION hkd.has_permission(bigint, text, text) SET search_path = hkd, public;
ALTER FUNCTION hkd.has_facility_access(bigint, uuid) SET search_path = hkd, public;
ALTER FUNCTION hkd.get_user_facilities(bigint) SET search_path = hkd, public;

REVOKE EXECUTE ON FUNCTION public.has_permission(bigint, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.has_facility_access(bigint, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_user_facilities(bigint) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.approve_user(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_my_role() FROM PUBLIC, anon;

REVOKE EXECUTE ON FUNCTION hkd.has_permission(bigint, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION hkd.has_facility_access(bigint, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION hkd.get_user_facilities(bigint) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION hkd.approve_user(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION hkd.get_my_role() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION hkd.admin_create_user(text, text, bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION hkd.admin_reset_password_via_email(text, text) FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. S2: Revoke active HKD sessions on password change/reset & user deactivation
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION hkd.set_hkd_user_password(p_token text, p_target_user_id bigint, p_new_password text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'hkd', 'public', 'extensions'
AS $function$
DECLARE
    v_caller RECORD;
    v_is_admin BOOLEAN;
BEGIN
    IF p_new_password IS NULL OR length(p_new_password) < 6 THEN
        RAISE EXCEPTION 'Mật khẩu phải có ít nhất 6 ký tự.';
    END IF;

    IF COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role'
       AND session_user NOT IN ('postgres', 'supabase_admin') THEN
        SELECT u.id, u.role, u.status, COALESCE(r.is_admin, FALSE) AS role_is_admin
        INTO v_caller
        FROM hkd.vgvina_sessions s
        JOIN hkd.vgvina_users u ON u.id = s.user_id
        LEFT JOIN hkd.vgvina_roles r ON r.id = u.role_id
        WHERE s.token = p_token AND s.expires_at > now()
        LIMIT 1;

        IF NOT FOUND OR v_caller.status NOT IN ('Active', 'Đang làm việc') THEN
            RAISE EXCEPTION 'Phiên đăng nhập không hợp lệ.';
        END IF;

        v_is_admin := v_caller.role_is_admin OR LOWER(COALESCE(v_caller.role, '')) IN ('admin', 'quản trị viên');
        IF NOT v_is_admin AND v_caller.id <> p_target_user_id THEN
            RAISE EXCEPTION 'Bạn không có quyền đổi mật khẩu tài khoản này.';
        END IF;
    END IF;

    INSERT INTO hkd.vgvina_user_credentials (user_id, password_hash, updated_at)
    VALUES (p_target_user_id, extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)), now())
    ON CONFLICT (user_id) DO UPDATE
    SET password_hash = EXCLUDED.password_hash, updated_at = now();

    -- Invalidate existing sessions of target user (keep current caller token if self-updating)
    DELETE FROM hkd.vgvina_sessions
    WHERE user_id = p_target_user_id
      AND token IS DISTINCT FROM p_token;
END;
$function$;

CREATE OR REPLACE FUNCTION hkd.change_hkd_own_password(p_token text, p_old_password text, p_new_password text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'hkd', 'public', 'extensions'
AS $function$
DECLARE
    v_user_id BIGINT;
    v_hash TEXT;
BEGIN
    IF p_new_password IS NULL OR length(p_new_password) < 6 THEN
        RAISE EXCEPTION 'Mật khẩu mới phải có ít nhất 6 ký tự.';
    END IF;

    SELECT s.user_id INTO v_user_id
    FROM hkd.vgvina_sessions s
    JOIN hkd.vgvina_users u ON u.id = s.user_id
    WHERE s.token = p_token AND s.expires_at > now() AND u.status IN ('Active', 'Đang làm việc')
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Phiên đăng nhập không hợp lệ.';
    END IF;

    SELECT password_hash INTO v_hash
    FROM hkd.vgvina_user_credentials
    WHERE user_id = v_user_id;

    IF NOT FOUND OR extensions.crypt(p_old_password, v_hash) <> v_hash THEN
        RAISE EXCEPTION 'Mật khẩu cũ không chính xác.';
    END IF;

    UPDATE hkd.vgvina_user_credentials
    SET password_hash = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)),
        updated_at = now()
    WHERE user_id = v_user_id;

    -- Revoke all other active sessions for this user
    DELETE FROM hkd.vgvina_sessions
    WHERE user_id = v_user_id
      AND token IS DISTINCT FROM p_token;
END;
$function$;

CREATE OR REPLACE FUNCTION hkd.revoke_hkd_sessions_on_status_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'hkd', 'public'
AS $function$
BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status
       AND COALESCE(NEW.status, '') NOT IN ('Active', 'Đang làm việc') THEN
        DELETE FROM hkd.vgvina_sessions WHERE user_id = NEW.id;
    END IF;
    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_revoke_hkd_sessions_on_status_change ON hkd.vgvina_users;
CREATE TRIGGER trg_revoke_hkd_sessions_on_status_change
AFTER UPDATE OF status ON hkd.vgvina_users
FOR EACH ROW
EXECUTE FUNCTION hkd.revoke_hkd_sessions_on_status_change();

-- -----------------------------------------------------------------------------
-- 3. S3: Fix hkd.audit_log_changes() to capture hkd.current_hkd_user_id()
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION hkd.audit_log_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'hkd', 'public', 'auth', 'extensions'
AS $function$
DECLARE
    v_user_id BIGINT;
    v_user_email TEXT;
    v_old_json JSONB;
    v_new_json JSONB;
BEGIN
    v_user_id := hkd.current_hkd_user_id();

    IF v_user_id IS NULL AND auth.uid() IS NOT NULL THEN
        SELECT email INTO v_user_email FROM auth.users WHERE id = auth.uid();
        IF v_user_email IS NOT NULL THEN
            SELECT id INTO v_user_id FROM hkd.vgvina_users WHERE lower(email) = lower(v_user_email) LIMIT 1;
        END IF;
    END IF;

    IF TG_OP IN ('DELETE', 'UPDATE') THEN
        v_old_json := to_jsonb(OLD) - 'password_hash';
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        v_new_json := to_jsonb(NEW) - 'password_hash';
    END IF;

    IF (TG_OP = 'DELETE') THEN
        INSERT INTO hkd.vgvina_audit_logs (
            table_name, record_id, action, old_values, new_values, user_id
        ) VALUES (
            TG_TABLE_NAME, OLD.id::TEXT, 'DELETE', v_old_json, NULL, v_user_id
        );
        RETURN OLD;
    ELSIF (TG_OP = 'UPDATE') THEN
        INSERT INTO hkd.vgvina_audit_logs (
            table_name, record_id, action, old_values, new_values, user_id
        ) VALUES (
            TG_TABLE_NAME, NEW.id::TEXT, 'UPDATE', v_old_json, v_new_json, v_user_id
        );
        RETURN NEW;
    ELSIF (TG_OP = 'INSERT') THEN
        INSERT INTO hkd.vgvina_audit_logs (
            table_name, record_id, action, old_values, new_values, user_id
        ) VALUES (
            TG_TABLE_NAME, NEW.id::TEXT, 'CREATE', NULL, v_new_json, v_user_id
        );
        RETURN NEW;
    END IF;
    RETURN NULL;
END;
$function$;

-- -----------------------------------------------------------------------------
-- 4. S4: Fix hkd.admin_delete_user() to clean partner_transfers & assignees
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION hkd.admin_delete_user(target_user_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'hkd', 'public'
AS $function$
BEGIN
  IF COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin') THEN
    IF NOT hkd.is_active_hkd_admin() THEN
      RAISE EXCEPTION 'Access denied. Active HKD admin session required.';
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM hkd.vgvina_users WHERE id = target_user_id) THEN
    RAISE EXCEPTION 'Thành viên ID % không tồn tại.', target_user_id;
  END IF;

  UPDATE hkd.vgvina_audit_logs SET user_id = NULL WHERE user_id = target_user_id;
  UPDATE hkd.vgvina_sales_orders SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE hkd.vgvina_purchase_orders SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE hkd.vgvina_internal_transfers SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE hkd.vgvina_scrapping_vouchers SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE hkd.vgvina_financial_transactions SET employee_id = NULL WHERE employee_id = target_user_id;
  UPDATE hkd.vgvina_debt_transactions SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE hkd.vgvina_partners SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;

  UPDATE hkd.vgvina_partner_transfers SET from_user_id = NULL WHERE from_user_id = target_user_id;
  UPDATE hkd.vgvina_partner_transfers SET to_user_id = NULL WHERE to_user_id = target_user_id;
  UPDATE hkd.vgvina_partner_transfers SET created_by = NULL WHERE created_by = target_user_id;

  DELETE FROM hkd.vgvina_sessions WHERE user_id = target_user_id;
  DELETE FROM hkd.vgvina_user_credentials WHERE user_id = target_user_id;
  DELETE FROM hkd.vgvina_user_facilities WHERE user_id = target_user_id;
  DELETE FROM hkd.vgvina_partner_users WHERE user_id = target_user_id;
  DELETE FROM hkd.vgvina_transaction_assignees WHERE employee_id = target_user_id;
  DELETE FROM hkd.vgvina_sales_order_assignees WHERE employee_id = target_user_id;
  DELETE FROM hkd.vgvina_purchase_order_assignees WHERE employee_id = target_user_id;
  DELETE FROM hkd.vgvina_internal_transfer_assignees WHERE employee_id = target_user_id;
  DELETE FROM hkd.vgvina_scrapping_assignees WHERE employee_id = target_user_id;
  DELETE FROM hkd.vgvina_return_assignees WHERE employee_id = target_user_id;
  DELETE FROM hkd.vgvina_debt_assignees WHERE employee_id = target_user_id;

  DELETE FROM hkd.vgvina_users WHERE id = target_user_id;
END;
$function$;

-- -----------------------------------------------------------------------------
-- 5. A3: Add `discount` column to sales & purchase orders (0 historical drift)
-- -----------------------------------------------------------------------------
ALTER TABLE public.vgvina_sales_orders ADD COLUMN IF NOT EXISTS discount NUMERIC NOT NULL DEFAULT 0;
ALTER TABLE public.vgvina_purchase_orders ADD COLUMN IF NOT EXISTS discount NUMERIC NOT NULL DEFAULT 0;
ALTER TABLE hkd.vgvina_sales_orders ADD COLUMN IF NOT EXISTS discount NUMERIC NOT NULL DEFAULT 0;
ALTER TABLE hkd.vgvina_purchase_orders ADD COLUMN IF NOT EXISTS discount NUMERIC NOT NULL DEFAULT 0;

-- -----------------------------------------------------------------------------
-- 6. A4: Add `initial_balance` to vgvina_accounts & backfill WITHOUT altering `balance`
-- -----------------------------------------------------------------------------
ALTER TABLE public.vgvina_accounts ADD COLUMN IF NOT EXISTS initial_balance NUMERIC NOT NULL DEFAULT 0;
ALTER TABLE hkd.vgvina_accounts ADD COLUMN IF NOT EXISTS initial_balance NUMERIC NOT NULL DEFAULT 0;

WITH pub_flows AS (
  SELECT
    account_id,
    COALESCE(SUM(CASE WHEN type = 'INCOME' THEN amount WHEN type = 'EXPENSE' THEN -amount ELSE 0 END), 0) AS net_flow
  FROM public.vgvina_financial_transactions
  WHERE account_id IS NOT NULL
  GROUP BY account_id
)
UPDATE public.vgvina_accounts a
SET initial_balance = CASE
  WHEN a.name IN ('TK KN', 'TK Nợ NCC') THEN 0
  ELSE COALESCE(a.balance, 0) - COALESCE(f.net_flow, 0)
END
FROM (SELECT id FROM public.vgvina_accounts) ids
LEFT JOIN pub_flows f ON f.account_id = ids.id
WHERE a.id = ids.id;

WITH hkd_flows AS (
  SELECT
    account_id,
    COALESCE(SUM(CASE WHEN type = 'INCOME' THEN amount WHEN type = 'EXPENSE' THEN -amount ELSE 0 END), 0) AS net_flow
  FROM hkd.vgvina_financial_transactions
  WHERE account_id IS NOT NULL
  GROUP BY account_id
)
UPDATE hkd.vgvina_accounts a
SET initial_balance = CASE
  WHEN a.name IN ('TK KN', 'TK Nợ NCC') THEN 0
  ELSE COALESCE(a.balance, 0) - COALESCE(f.net_flow, 0)
END
FROM (SELECT id FROM hkd.vgvina_accounts) ids
LEFT JOIN hkd_flows f ON f.account_id = ids.id
WHERE a.id = ids.id;

-- -----------------------------------------------------------------------------
-- 7. P4: Add missing Foreign Key B-Tree indexes across public & hkd
-- -----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_pub_internal_transfer_items_transfer_id ON public.vgvina_internal_transfer_items (transfer_id);
CREATE INDEX IF NOT EXISTS idx_pub_internal_transfer_items_product_id  ON public.vgvina_internal_transfer_items (product_id);
CREATE INDEX IF NOT EXISTS idx_pub_return_voucher_items_return_id      ON public.vgvina_return_voucher_items (return_id);
CREATE INDEX IF NOT EXISTS idx_pub_return_voucher_items_product_id     ON public.vgvina_return_voucher_items (product_id);
CREATE INDEX IF NOT EXISTS idx_pub_scrapping_voucher_items_scrapping_id ON public.vgvina_scrapping_voucher_items (scrapping_id);
CREATE INDEX IF NOT EXISTS idx_pub_scrapping_voucher_items_product_id  ON public.vgvina_scrapping_voucher_items (product_id);
CREATE INDEX IF NOT EXISTS idx_pub_partner_transfers_partner_id        ON public.vgvina_partner_transfers (partner_id);
CREATE INDEX IF NOT EXISTS idx_pub_sales_orders_assigned_user_id       ON public.vgvina_sales_orders (assigned_user_id);
CREATE INDEX IF NOT EXISTS idx_pub_purchase_orders_assigned_user_id    ON public.vgvina_purchase_orders (assigned_user_id);
CREATE INDEX IF NOT EXISTS idx_pub_fin_txns_category_id                ON public.vgvina_financial_transactions (category_id);
CREATE INDEX IF NOT EXISTS idx_pub_fin_txns_employee_id                ON public.vgvina_financial_transactions (employee_id);
CREATE INDEX IF NOT EXISTS idx_pub_debt_txns_assigned_user_id          ON public.vgvina_debt_transactions (assigned_user_id);

CREATE INDEX IF NOT EXISTS idx_hkd_internal_transfer_items_transfer_id ON hkd.vgvina_internal_transfer_items (transfer_id);
CREATE INDEX IF NOT EXISTS idx_hkd_internal_transfer_items_product_id  ON hkd.vgvina_internal_transfer_items (product_id);
CREATE INDEX IF NOT EXISTS idx_hkd_return_voucher_items_return_id      ON hkd.vgvina_return_voucher_items (return_id);
CREATE INDEX IF NOT EXISTS idx_hkd_return_voucher_items_product_id     ON hkd.vgvina_return_voucher_items (product_id);
CREATE INDEX IF NOT EXISTS idx_hkd_scrapping_voucher_items_scrapping_id ON hkd.vgvina_scrapping_voucher_items (scrapping_id);
CREATE INDEX IF NOT EXISTS idx_hkd_scrapping_voucher_items_product_id  ON hkd.vgvina_scrapping_voucher_items (product_id);
CREATE INDEX IF NOT EXISTS idx_hkd_partner_transfers_partner_id        ON hkd.vgvina_partner_transfers (partner_id);
CREATE INDEX IF NOT EXISTS idx_hkd_sales_orders_assigned_user_id       ON hkd.vgvina_sales_orders (assigned_user_id);
CREATE INDEX IF NOT EXISTS idx_hkd_purchase_orders_assigned_user_id    ON hkd.vgvina_purchase_orders (assigned_user_id);
CREATE INDEX IF NOT EXISTS idx_hkd_fin_txns_category_id                ON hkd.vgvina_financial_transactions (category_id);
CREATE INDEX IF NOT EXISTS idx_hkd_fin_txns_employee_id                ON hkd.vgvina_financial_transactions (employee_id);
CREATE INDEX IF NOT EXISTS idx_hkd_debt_txns_assigned_user_id          ON hkd.vgvina_debt_transactions (assigned_user_id);

NOTIFY pgrst, 'reload schema';

COMMIT;
