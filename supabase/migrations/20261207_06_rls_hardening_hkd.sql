-- =============================================================================
-- MIGRATION 06: Strict RLS Hardening for hkd.vgvina_* Tables via x-hkd-token
-- IMPORTANT: Run ONLY AFTER deploying Frontend code with x-hkd-token header
--            injection in src/supabaseClient.ts.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Session-Token Helper Functions for HKD RLS Policies
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION hkd.current_hkd_token()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = hkd, public
AS $$
DECLARE
  v_headers TEXT;
BEGIN
  v_headers := current_setting('request.headers', true);
  IF v_headers IS NULL OR v_headers = '' THEN
    RETURN NULL;
  END IF;
  RETURN NULLIF(btrim((v_headers::jsonb ->> 'x-hkd-token')), '');
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION hkd.current_hkd_user_id()
RETURNS BIGINT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = hkd, public
AS $$
  SELECT s.user_id
  FROM hkd.vgvina_sessions s
  WHERE s.token = hkd.current_hkd_token()
    AND s.expires_at > now()
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION hkd.is_active_hkd_user()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = hkd, public
AS $$
  SELECT CASE
    WHEN hkd.current_hkd_token() IS NULL THEN FALSE
    ELSE EXISTS (
      SELECT 1
      FROM hkd.vgvina_sessions s
      JOIN hkd.vgvina_users vu ON vu.id = s.user_id
      WHERE s.token = hkd.current_hkd_token()
        AND s.expires_at > now()
        AND vu.status IN ('Active', 'Đang làm việc')
    )
  END;
$$;

CREATE OR REPLACE FUNCTION hkd.is_active_hkd_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = hkd, public
AS $$
  SELECT CASE
    WHEN hkd.current_hkd_token() IS NULL THEN FALSE
    ELSE EXISTS (
      SELECT 1
      FROM hkd.vgvina_sessions s
      JOIN hkd.vgvina_users vu ON vu.id = s.user_id
      LEFT JOIN hkd.vgvina_roles r ON r.id = vu.role_id
      WHERE s.token = hkd.current_hkd_token()
        AND s.expires_at > now()
        AND vu.status IN ('Active', 'Đang làm việc')
        AND (
          r.is_admin = TRUE
          OR LOWER(COALESCE(vu.role, '')) IN ('admin', 'quản trị viên')
        )
    )
  END;
$$;

GRANT EXECUTE ON FUNCTION hkd.current_hkd_token() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION hkd.current_hkd_user_id() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION hkd.is_active_hkd_user() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION hkd.is_active_hkd_admin() TO anon, authenticated, service_role;

-- Prevent non-admin HKD users from escalating their own role, role_id, status, email, or username
CREATE OR REPLACE FUNCTION hkd.prevent_hkd_user_privilege_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = hkd, public
AS $$
BEGIN
  IF current_setting('role', true) = 'service_role' OR hkd.is_active_hkd_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role
     OR NEW.role_id IS DISTINCT FROM OLD.role_id
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.email IS DISTINCT FROM OLD.email
     OR NEW.username IS DISTINCT FROM OLD.username THEN
    RAISE EXCEPTION 'Access denied: only HKD administrators may change role, role_id, status, email, or username.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_hkd_user_privilege_escalation ON hkd.vgvina_users;
CREATE TRIGGER trg_prevent_hkd_user_privilege_escalation
  BEFORE UPDATE ON hkd.vgvina_users
  FOR EACH ROW
  EXECUTE FUNCTION hkd.prevent_hkd_user_privilege_escalation();

-- Align hkd.admin_delete_user with x-hkd-token admin check
CREATE OR REPLACE FUNCTION hkd.admin_delete_user(target_user_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'hkd', 'public'
AS $function$
BEGIN
  IF current_setting('role', true) <> 'service_role' THEN
    IF NOT hkd.is_active_hkd_admin() THEN
      RAISE EXCEPTION 'Access denied. Active HKD admin session required.';
    END IF;
  END IF;

  UPDATE hkd.vgvina_audit_logs SET user_id = NULL WHERE user_id = target_user_id;
  UPDATE hkd.vgvina_sales_orders SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE hkd.vgvina_purchase_orders SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE hkd.vgvina_internal_transfers SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE hkd.vgvina_scrapping_vouchers SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE hkd.vgvina_financial_transactions SET employee_id = NULL WHERE employee_id = target_user_id;
  UPDATE hkd.vgvina_debt_transactions SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;
  UPDATE hkd.vgvina_partners SET assigned_user_id = NULL WHERE assigned_user_id = target_user_id;

  DELETE FROM hkd.vgvina_user_facilities WHERE user_id = target_user_id;
  DELETE FROM hkd.vgvina_users WHERE id = target_user_id;
END;
$function$;

GRANT EXECUTE ON FUNCTION hkd.admin_delete_user(bigint) TO anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Enable RLS on all 44 hkd.vgvina_* tables
-- -----------------------------------------------------------------------------
ALTER TABLE hkd.vgvina_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_debt_assignees ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_debt_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_facilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_financial_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_internal_transfer_assignees ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_internal_transfer_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_internal_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_inventory ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_partner_facilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_partner_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_partner_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_product_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_purchase_order_assignees ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_purchase_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_return_assignees ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_return_voucher_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_return_vouchers ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_sales_order_assignees ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_sales_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_sales_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_scrapping_assignees ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_scrapping_voucher_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_scrapping_vouchers ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_transaction_assignees ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_transaction_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_user_facilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_users ENABLE ROW LEVEL SECURITY;

-- Auth & Backup tables (zero policies -> strictly inaccessible via REST)
ALTER TABLE hkd.vgvina_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_user_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_internal_transfer_items_backup_pre_inventory_split ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_internal_transfers_backup_pre_inventory_split ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_products_backup_pre_inventory_split ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_purchase_order_items_backup_pre_inventory_split ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_return_voucher_items_backup_pre_inventory_split ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_sales_order_items_backup_pre_inventory_split ENABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_scrapping_voucher_items_backup_pre_inventory_split ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 3. Drop all 36 permissive {public}/{anon}/{authenticated} policies in hkd
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_debt_assignees;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_debt_transactions;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_facilities;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_financial_transactions;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_internal_transfer_assignees;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_internal_transfer_items;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_internal_transfers;
DROP POLICY IF EXISTS "vgvina_inventory_all" ON hkd.vgvina_inventory;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_partner_facilities;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_partner_users;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_partners;
DROP POLICY IF EXISTS "Public Access Permissions" ON hkd.vgvina_permissions;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_product_categories;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_products;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_purchase_order_assignees;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_purchase_order_items;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_purchase_orders;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_return_assignees;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_return_voucher_items;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_return_vouchers;
DROP POLICY IF EXISTS "Public Access Role Permissions" ON hkd.vgvina_role_permissions;
DROP POLICY IF EXISTS "Public Access Roles" ON hkd.vgvina_roles;
DROP POLICY IF EXISTS "Enable read access for all authenticated users" ON hkd.vgvina_roles;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_sales_order_assignees;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_sales_order_items;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_sales_orders;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_scrapping_assignees;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_scrapping_voucher_items;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_scrapping_vouchers;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_transaction_assignees;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_transaction_categories;
DROP POLICY IF EXISTS "Enable insert access for anon" ON hkd.vgvina_users;
DROP POLICY IF EXISTS "Enable read access for anon" ON hkd.vgvina_users;
DROP POLICY IF EXISTS "Public Access" ON hkd.vgvina_users;
DROP POLICY IF EXISTS "Public Insert User" ON hkd.vgvina_users;
DROP POLICY IF EXISTS "Public Read Access" ON hkd.vgvina_users;

-- -----------------------------------------------------------------------------
-- 4. Create strict token-verified policies on hkd.vgvina_*
-- -----------------------------------------------------------------------------

-- 4a. vgvina_users: SELECT own row (even Pending/Inactive) OR active HKD user;
--     INSERT/DELETE admin only; UPDATE admin OR active user's own profile
DROP POLICY IF EXISTS "hkd_users_select_session" ON hkd.vgvina_users;
CREATE POLICY "hkd_users_select_session"
  ON hkd.vgvina_users
  FOR SELECT
  TO anon, authenticated
  USING (
    id = (SELECT hkd.current_hkd_user_id())
    OR (SELECT hkd.is_active_hkd_user())
  );

DROP POLICY IF EXISTS "hkd_users_insert_admin" ON hkd.vgvina_users;
CREATE POLICY "hkd_users_insert_admin"
  ON hkd.vgvina_users
  FOR INSERT
  TO anon, authenticated
  WITH CHECK ((SELECT hkd.is_active_hkd_admin()));

DROP POLICY IF EXISTS "hkd_users_update_admin_or_self" ON hkd.vgvina_users;
CREATE POLICY "hkd_users_update_admin_or_self"
  ON hkd.vgvina_users
  FOR UPDATE
  TO anon, authenticated
  USING (
    (SELECT hkd.is_active_hkd_admin())
    OR (
      (SELECT hkd.is_active_hkd_user())
      AND id = (SELECT hkd.current_hkd_user_id())
    )
  )
  WITH CHECK (
    (SELECT hkd.is_active_hkd_admin())
    OR (
      (SELECT hkd.is_active_hkd_user())
      AND id = (SELECT hkd.current_hkd_user_id())
    )
  );

DROP POLICY IF EXISTS "hkd_users_delete_admin" ON hkd.vgvina_users;
CREATE POLICY "hkd_users_delete_admin"
  ON hkd.vgvina_users
  FOR DELETE
  TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_admin()));

-- 4b. RBAC metadata tables
DROP POLICY IF EXISTS "hkd_roles_select_active" ON hkd.vgvina_roles;
CREATE POLICY "hkd_roles_select_active"
  ON hkd.vgvina_roles FOR SELECT TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_roles_write_admin" ON hkd.vgvina_roles;
CREATE POLICY "hkd_roles_write_admin"
  ON hkd.vgvina_roles FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_admin()))
  WITH CHECK ((SELECT hkd.is_active_hkd_admin()));

DROP POLICY IF EXISTS "hkd_permissions_select_active" ON hkd.vgvina_permissions;
CREATE POLICY "hkd_permissions_select_active"
  ON hkd.vgvina_permissions FOR SELECT TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_permissions_write_admin" ON hkd.vgvina_permissions;
CREATE POLICY "hkd_permissions_write_admin"
  ON hkd.vgvina_permissions FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_admin()))
  WITH CHECK ((SELECT hkd.is_active_hkd_admin()));

DROP POLICY IF EXISTS "hkd_role_permissions_select_active" ON hkd.vgvina_role_permissions;
CREATE POLICY "hkd_role_permissions_select_active"
  ON hkd.vgvina_role_permissions FOR SELECT TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_role_permissions_write_admin" ON hkd.vgvina_role_permissions;
CREATE POLICY "hkd_role_permissions_write_admin"
  ON hkd.vgvina_role_permissions FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_admin()))
  WITH CHECK ((SELECT hkd.is_active_hkd_admin()));

-- 4c. Audit logs
DROP POLICY IF EXISTS "hkd_audit_logs_select_active" ON hkd.vgvina_audit_logs;
CREATE POLICY "hkd_audit_logs_select_active"
  ON hkd.vgvina_audit_logs FOR SELECT TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_audit_logs_insert_active" ON hkd.vgvina_audit_logs;
CREATE POLICY "hkd_audit_logs_insert_active"
  ON hkd.vgvina_audit_logs FOR INSERT TO anon, authenticated
  WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_audit_logs_admin_modify" ON hkd.vgvina_audit_logs;
CREATE POLICY "hkd_audit_logs_admin_modify"
  ON hkd.vgvina_audit_logs FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_admin()))
  WITH CHECK ((SELECT hkd.is_active_hkd_admin()));

-- 4d. All remaining active operational hkd.vgvina_* tables
DROP POLICY IF EXISTS "hkd_accounts_active" ON hkd.vgvina_accounts;
CREATE POLICY "hkd_accounts_active" ON hkd.vgvina_accounts FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_debt_assignees_active" ON hkd.vgvina_debt_assignees;
CREATE POLICY "hkd_debt_assignees_active" ON hkd.vgvina_debt_assignees FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_debt_transactions_active" ON hkd.vgvina_debt_transactions;
CREATE POLICY "hkd_debt_transactions_active" ON hkd.vgvina_debt_transactions FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_facilities_active" ON hkd.vgvina_facilities;
CREATE POLICY "hkd_facilities_active" ON hkd.vgvina_facilities FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_financial_transactions_active" ON hkd.vgvina_financial_transactions;
CREATE POLICY "hkd_financial_transactions_active" ON hkd.vgvina_financial_transactions FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_internal_transfer_assignees_active" ON hkd.vgvina_internal_transfer_assignees;
CREATE POLICY "hkd_internal_transfer_assignees_active" ON hkd.vgvina_internal_transfer_assignees FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_internal_transfer_items_active" ON hkd.vgvina_internal_transfer_items;
CREATE POLICY "hkd_internal_transfer_items_active" ON hkd.vgvina_internal_transfer_items FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_internal_transfers_active" ON hkd.vgvina_internal_transfers;
CREATE POLICY "hkd_internal_transfers_active" ON hkd.vgvina_internal_transfers FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_inventory_active" ON hkd.vgvina_inventory;
CREATE POLICY "hkd_inventory_active" ON hkd.vgvina_inventory FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_partner_facilities_active" ON hkd.vgvina_partner_facilities;
CREATE POLICY "hkd_partner_facilities_active" ON hkd.vgvina_partner_facilities FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_partner_transfers_active" ON hkd.vgvina_partner_transfers;
CREATE POLICY "hkd_partner_transfers_active" ON hkd.vgvina_partner_transfers FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_partner_users_active" ON hkd.vgvina_partner_users;
CREATE POLICY "hkd_partner_users_active" ON hkd.vgvina_partner_users FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_partners_active" ON hkd.vgvina_partners;
CREATE POLICY "hkd_partners_active" ON hkd.vgvina_partners FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_product_categories_active" ON hkd.vgvina_product_categories;
CREATE POLICY "hkd_product_categories_active" ON hkd.vgvina_product_categories FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_products_active" ON hkd.vgvina_products;
CREATE POLICY "hkd_products_active" ON hkd.vgvina_products FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_purchase_order_assignees_active" ON hkd.vgvina_purchase_order_assignees;
CREATE POLICY "hkd_purchase_order_assignees_active" ON hkd.vgvina_purchase_order_assignees FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_purchase_order_items_active" ON hkd.vgvina_purchase_order_items;
CREATE POLICY "hkd_purchase_order_items_active" ON hkd.vgvina_purchase_order_items FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_purchase_orders_active" ON hkd.vgvina_purchase_orders;
CREATE POLICY "hkd_purchase_orders_active" ON hkd.vgvina_purchase_orders FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_return_assignees_active" ON hkd.vgvina_return_assignees;
CREATE POLICY "hkd_return_assignees_active" ON hkd.vgvina_return_assignees FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_return_voucher_items_active" ON hkd.vgvina_return_voucher_items;
CREATE POLICY "hkd_return_voucher_items_active" ON hkd.vgvina_return_voucher_items FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_return_vouchers_active" ON hkd.vgvina_return_vouchers;
CREATE POLICY "hkd_return_vouchers_active" ON hkd.vgvina_return_vouchers FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_sales_order_assignees_active" ON hkd.vgvina_sales_order_assignees;
CREATE POLICY "hkd_sales_order_assignees_active" ON hkd.vgvina_sales_order_assignees FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_sales_order_items_active" ON hkd.vgvina_sales_order_items;
CREATE POLICY "hkd_sales_order_items_active" ON hkd.vgvina_sales_order_items FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_sales_orders_active" ON hkd.vgvina_sales_orders;
CREATE POLICY "hkd_sales_orders_active" ON hkd.vgvina_sales_orders FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_scrapping_assignees_active" ON hkd.vgvina_scrapping_assignees;
CREATE POLICY "hkd_scrapping_assignees_active" ON hkd.vgvina_scrapping_assignees FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_scrapping_voucher_items_active" ON hkd.vgvina_scrapping_voucher_items;
CREATE POLICY "hkd_scrapping_voucher_items_active" ON hkd.vgvina_scrapping_voucher_items FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_scrapping_vouchers_active" ON hkd.vgvina_scrapping_vouchers;
CREATE POLICY "hkd_scrapping_vouchers_active" ON hkd.vgvina_scrapping_vouchers FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_transaction_assignees_active" ON hkd.vgvina_transaction_assignees;
CREATE POLICY "hkd_transaction_assignees_active" ON hkd.vgvina_transaction_assignees FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_transaction_categories_active" ON hkd.vgvina_transaction_categories;
CREATE POLICY "hkd_transaction_categories_active" ON hkd.vgvina_transaction_categories FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

DROP POLICY IF EXISTS "hkd_user_facilities_active" ON hkd.vgvina_user_facilities;
CREATE POLICY "hkd_user_facilities_active" ON hkd.vgvina_user_facilities FOR ALL TO anon, authenticated
  USING ((SELECT hkd.is_active_hkd_user())) WITH CHECK ((SELECT hkd.is_active_hkd_user()));

COMMIT;

NOTIFY pgrst, 'reload schema';
