-- =============================================================================
-- MIGRATION 04: Strict RLS Hardening for public.vgvina_* Tables
-- IMPORTANT: Run ONLY AFTER deploying Frontend code using Login/Register RPCs.
-- Zero impact on non-VGVINA tables in public or on hkd schema.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Helper Functions for RLS Policies (SECURITY DEFINER, fast initPlan)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_auth_email()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
  SELECT u.email
  FROM auth.users u
  WHERE u.id = auth.uid()
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_active_vgvina_user()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN FALSE
    ELSE EXISTS (
      SELECT 1
      FROM auth.users u
      JOIN public.vgvina_users vu ON lower(vu.email) = lower(u.email)
      WHERE u.id = auth.uid()
        AND vu.status IN ('Active', 'Đang làm việc')
    )
  END;
$$;

CREATE OR REPLACE FUNCTION public.is_active_vgvina_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN FALSE
    ELSE EXISTS (
      SELECT 1
      FROM auth.users u
      JOIN public.vgvina_users vu ON lower(vu.email) = lower(u.email)
      LEFT JOIN public.vgvina_roles r ON r.id = vu.role_id
      WHERE u.id = auth.uid()
        AND vu.status IN ('Active', 'Đang làm việc')
        AND (
          r.is_admin = TRUE
          OR LOWER(COALESCE(vu.role, '')) IN ('admin', 'quản trị viên')
        )
    )
  END;
$$;

REVOKE ALL ON FUNCTION public.current_auth_email() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_auth_email() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_active_vgvina_user() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_vgvina_user() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_active_vgvina_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_vgvina_admin() TO authenticated, service_role;

-- Prevent non-admin users from escalating their own role, role_id, status, email, or username
CREATE OR REPLACE FUNCTION public.prevent_vgvina_user_privilege_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
BEGIN
  IF current_setting('role', true) = 'service_role' OR public.is_active_vgvina_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role
     OR NEW.role_id IS DISTINCT FROM OLD.role_id
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.email IS DISTINCT FROM OLD.email
     OR NEW.username IS DISTINCT FROM OLD.username THEN
    RAISE EXCEPTION 'Access denied: only administrators may change role, role_id, status, email, or username.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_vgvina_user_privilege_escalation ON public.vgvina_users;
CREATE TRIGGER trg_prevent_vgvina_user_privilege_escalation
  BEFORE UPDATE ON public.vgvina_users
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_vgvina_user_privilege_escalation();

-- -----------------------------------------------------------------------------
-- 2. Enable RLS on all 42 public.vgvina_* tables
-- -----------------------------------------------------------------------------
ALTER TABLE public.vgvina_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_debt_assignees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_debt_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_facilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_financial_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_internal_transfer_assignees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_internal_transfer_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_internal_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_inventory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_partner_facilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_partner_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_partner_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_product_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_purchase_order_assignees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_purchase_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_return_assignees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_return_voucher_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_return_vouchers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_sales_order_assignees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_sales_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_sales_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_scrapping_assignees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_scrapping_voucher_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_scrapping_vouchers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_transaction_assignees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_transaction_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_user_facilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_users ENABLE ROW LEVEL SECURITY;

-- Enable RLS on backup tables (with zero policies -> blocks all REST API access)
ALTER TABLE public.vgvina_internal_transfer_items_backup_pre_inventory_split ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_internal_transfers_backup_pre_inventory_split ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_products_backup_pre_inventory_split ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_purchase_order_items_backup_pre_inventory_split ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_return_voucher_items_backup_pre_inventory_split ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_sales_order_items_backup_pre_inventory_split ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_scrapping_voucher_items_backup_pre_inventory_split ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 3. Drop all 36 existing permissive {public}/{anon}/{authenticated} policies
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_debt_assignees;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_debt_transactions;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_facilities;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_financial_transactions;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_internal_transfer_assignees;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_internal_transfer_items;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_internal_transfers;
DROP POLICY IF EXISTS "vgvina_inventory_all" ON public.vgvina_inventory;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_partner_facilities;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_partner_users;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_partners;
DROP POLICY IF EXISTS "Public Access Permissions" ON public.vgvina_permissions;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_product_categories;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_products;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_purchase_order_assignees;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_purchase_order_items;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_purchase_orders;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_return_assignees;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_return_voucher_items;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_return_vouchers;
DROP POLICY IF EXISTS "Public Access Role Permissions" ON public.vgvina_role_permissions;
DROP POLICY IF EXISTS "Public Access Roles" ON public.vgvina_roles;
DROP POLICY IF EXISTS "Enable read access for all authenticated users" ON public.vgvina_roles;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_sales_order_assignees;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_sales_order_items;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_sales_orders;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_scrapping_assignees;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_scrapping_voucher_items;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_scrapping_vouchers;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_transaction_assignees;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_transaction_categories;
DROP POLICY IF EXISTS "Enable insert access for anon" ON public.vgvina_users;
DROP POLICY IF EXISTS "Enable read access for anon" ON public.vgvina_users;
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_users;
DROP POLICY IF EXISTS "Public Insert User" ON public.vgvina_users;
DROP POLICY IF EXISTS "Public Read Access" ON public.vgvina_users;

-- -----------------------------------------------------------------------------
-- 4. Create strict {authenticated} policies
-- -----------------------------------------------------------------------------

-- 4a. vgvina_users: SELECT own row (even Pending/Inactive for UserStatusGuard) OR active user;
--     INSERT/DELETE admin only; UPDATE admin OR active user's own profile (fields guarded by trigger)
DROP POLICY IF EXISTS "vgvina_users_select_auth" ON public.vgvina_users;
CREATE POLICY "vgvina_users_select_auth"
  ON public.vgvina_users
  FOR SELECT
  TO authenticated
  USING (
    lower(email) = lower(COALESCE((SELECT public.current_auth_email()), ''))
    OR (SELECT public.is_active_vgvina_user())
  );

DROP POLICY IF EXISTS "vgvina_users_insert_admin" ON public.vgvina_users;
CREATE POLICY "vgvina_users_insert_admin"
  ON public.vgvina_users
  FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT public.is_active_vgvina_admin()));

DROP POLICY IF EXISTS "vgvina_users_update_admin_or_self" ON public.vgvina_users;
CREATE POLICY "vgvina_users_update_admin_or_self"
  ON public.vgvina_users
  FOR UPDATE
  TO authenticated
  USING (
    (SELECT public.is_active_vgvina_admin())
    OR (
      (SELECT public.is_active_vgvina_user())
      AND lower(email) = lower(COALESCE((SELECT public.current_auth_email()), ''))
    )
  )
  WITH CHECK (
    (SELECT public.is_active_vgvina_admin())
    OR (
      (SELECT public.is_active_vgvina_user())
      AND lower(email) = lower(COALESCE((SELECT public.current_auth_email()), ''))
    )
  );

DROP POLICY IF EXISTS "vgvina_users_delete_admin" ON public.vgvina_users;
CREATE POLICY "vgvina_users_delete_admin"
  ON public.vgvina_users
  FOR DELETE
  TO authenticated
  USING ((SELECT public.is_active_vgvina_admin()));

-- 4b. RBAC metadata tables (vgvina_roles, vgvina_permissions, vgvina_role_permissions):
--     SELECT by active user; INSERT/UPDATE/DELETE by admin only
DROP POLICY IF EXISTS "vgvina_roles_select_active" ON public.vgvina_roles;
CREATE POLICY "vgvina_roles_select_active"
  ON public.vgvina_roles
  FOR SELECT
  TO authenticated
  USING ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_roles_write_admin" ON public.vgvina_roles;
CREATE POLICY "vgvina_roles_write_admin"
  ON public.vgvina_roles
  FOR ALL
  TO authenticated
  USING ((SELECT public.is_active_vgvina_admin()))
  WITH CHECK ((SELECT public.is_active_vgvina_admin()));

DROP POLICY IF EXISTS "vgvina_permissions_select_active" ON public.vgvina_permissions;
CREATE POLICY "vgvina_permissions_select_active"
  ON public.vgvina_permissions
  FOR SELECT
  TO authenticated
  USING ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_permissions_write_admin" ON public.vgvina_permissions;
CREATE POLICY "vgvina_permissions_write_admin"
  ON public.vgvina_permissions
  FOR ALL
  TO authenticated
  USING ((SELECT public.is_active_vgvina_admin()))
  WITH CHECK ((SELECT public.is_active_vgvina_admin()));

DROP POLICY IF EXISTS "vgvina_role_permissions_select_active" ON public.vgvina_role_permissions;
CREATE POLICY "vgvina_role_permissions_select_active"
  ON public.vgvina_role_permissions
  FOR SELECT
  TO authenticated
  USING ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_role_permissions_write_admin" ON public.vgvina_role_permissions;
CREATE POLICY "vgvina_role_permissions_write_admin"
  ON public.vgvina_role_permissions
  FOR ALL
  TO authenticated
  USING ((SELECT public.is_active_vgvina_admin()))
  WITH CHECK ((SELECT public.is_active_vgvina_admin()));

-- 4c. vgvina_audit_logs: SELECT/INSERT active users; UPDATE/DELETE admin only (e.g., user cleanup)
DROP POLICY IF EXISTS "vgvina_audit_logs_select_active" ON public.vgvina_audit_logs;
CREATE POLICY "vgvina_audit_logs_select_active"
  ON public.vgvina_audit_logs
  FOR SELECT
  TO authenticated
  USING ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_audit_logs_insert_active" ON public.vgvina_audit_logs;
CREATE POLICY "vgvina_audit_logs_insert_active"
  ON public.vgvina_audit_logs
  FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_audit_logs_admin_modify" ON public.vgvina_audit_logs;
CREATE POLICY "vgvina_audit_logs_admin_modify"
  ON public.vgvina_audit_logs
  FOR ALL
  TO authenticated
  USING ((SELECT public.is_active_vgvina_admin()))
  WITH CHECK ((SELECT public.is_active_vgvina_admin()));

-- 4d. All remaining active operational public.vgvina_* tables: ALL for active authenticated users
DROP POLICY IF EXISTS "vgvina_accounts_active" ON public.vgvina_accounts;
CREATE POLICY "vgvina_accounts_active" ON public.vgvina_accounts FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_debt_assignees_active" ON public.vgvina_debt_assignees;
CREATE POLICY "vgvina_debt_assignees_active" ON public.vgvina_debt_assignees FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_debt_transactions_active" ON public.vgvina_debt_transactions;
CREATE POLICY "vgvina_debt_transactions_active" ON public.vgvina_debt_transactions FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_facilities_active" ON public.vgvina_facilities;
CREATE POLICY "vgvina_facilities_active" ON public.vgvina_facilities FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_financial_transactions_active" ON public.vgvina_financial_transactions;
CREATE POLICY "vgvina_financial_transactions_active" ON public.vgvina_financial_transactions FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_internal_transfer_assignees_active" ON public.vgvina_internal_transfer_assignees;
CREATE POLICY "vgvina_internal_transfer_assignees_active" ON public.vgvina_internal_transfer_assignees FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_internal_transfer_items_active" ON public.vgvina_internal_transfer_items;
CREATE POLICY "vgvina_internal_transfer_items_active" ON public.vgvina_internal_transfer_items FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_internal_transfers_active" ON public.vgvina_internal_transfers;
CREATE POLICY "vgvina_internal_transfers_active" ON public.vgvina_internal_transfers FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_inventory_active" ON public.vgvina_inventory;
CREATE POLICY "vgvina_inventory_active" ON public.vgvina_inventory FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_partner_facilities_active" ON public.vgvina_partner_facilities;
CREATE POLICY "vgvina_partner_facilities_active" ON public.vgvina_partner_facilities FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_partner_transfers_active" ON public.vgvina_partner_transfers;
CREATE POLICY "vgvina_partner_transfers_active" ON public.vgvina_partner_transfers FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_partner_users_active" ON public.vgvina_partner_users;
CREATE POLICY "vgvina_partner_users_active" ON public.vgvina_partner_users FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_partners_active" ON public.vgvina_partners;
CREATE POLICY "vgvina_partners_active" ON public.vgvina_partners FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_product_categories_active" ON public.vgvina_product_categories;
CREATE POLICY "vgvina_product_categories_active" ON public.vgvina_product_categories FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_products_active" ON public.vgvina_products;
CREATE POLICY "vgvina_products_active" ON public.vgvina_products FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_purchase_order_assignees_active" ON public.vgvina_purchase_order_assignees;
CREATE POLICY "vgvina_purchase_order_assignees_active" ON public.vgvina_purchase_order_assignees FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_purchase_order_items_active" ON public.vgvina_purchase_order_items;
CREATE POLICY "vgvina_purchase_order_items_active" ON public.vgvina_purchase_order_items FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_purchase_orders_active" ON public.vgvina_purchase_orders;
CREATE POLICY "vgvina_purchase_orders_active" ON public.vgvina_purchase_orders FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_return_assignees_active" ON public.vgvina_return_assignees;
CREATE POLICY "vgvina_return_assignees_active" ON public.vgvina_return_assignees FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_return_voucher_items_active" ON public.vgvina_return_voucher_items;
CREATE POLICY "vgvina_return_voucher_items_active" ON public.vgvina_return_voucher_items FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_return_vouchers_active" ON public.vgvina_return_vouchers;
CREATE POLICY "vgvina_return_vouchers_active" ON public.vgvina_return_vouchers FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_sales_order_assignees_active" ON public.vgvina_sales_order_assignees;
CREATE POLICY "vgvina_sales_order_assignees_active" ON public.vgvina_sales_order_assignees FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_sales_order_items_active" ON public.vgvina_sales_order_items;
CREATE POLICY "vgvina_sales_order_items_active" ON public.vgvina_sales_order_items FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_sales_orders_active" ON public.vgvina_sales_orders;
CREATE POLICY "vgvina_sales_orders_active" ON public.vgvina_sales_orders FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_scrapping_assignees_active" ON public.vgvina_scrapping_assignees;
CREATE POLICY "vgvina_scrapping_assignees_active" ON public.vgvina_scrapping_assignees FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_scrapping_voucher_items_active" ON public.vgvina_scrapping_voucher_items;
CREATE POLICY "vgvina_scrapping_voucher_items_active" ON public.vgvina_scrapping_voucher_items FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_scrapping_vouchers_active" ON public.vgvina_scrapping_vouchers;
CREATE POLICY "vgvina_scrapping_vouchers_active" ON public.vgvina_scrapping_vouchers FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_transaction_assignees_active" ON public.vgvina_transaction_assignees;
CREATE POLICY "vgvina_transaction_assignees_active" ON public.vgvina_transaction_assignees FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_transaction_categories_active" ON public.vgvina_transaction_categories;
CREATE POLICY "vgvina_transaction_categories_active" ON public.vgvina_transaction_categories FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

DROP POLICY IF EXISTS "vgvina_user_facilities_active" ON public.vgvina_user_facilities;
CREATE POLICY "vgvina_user_facilities_active" ON public.vgvina_user_facilities FOR ALL TO authenticated
  USING ((SELECT public.is_active_vgvina_user())) WITH CHECK ((SELECT public.is_active_vgvina_user()));

COMMIT;
