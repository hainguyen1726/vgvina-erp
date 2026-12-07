-- =============================================================================
-- ROLLBACK 04: Restore Original RLS State & 36 Policies on public.vgvina_*
-- =============================================================================

BEGIN;

-- 1. Drop trigger and helper functions created in Migration 04
DROP TRIGGER IF EXISTS trg_prevent_vgvina_user_privilege_escalation ON public.vgvina_users;
DROP FUNCTION IF EXISTS public.prevent_vgvina_user_privilege_escalation();

-- 2. Drop strict policies created in Migration 04
DROP POLICY IF EXISTS "vgvina_users_select_auth" ON public.vgvina_users;
DROP POLICY IF EXISTS "vgvina_users_insert_admin" ON public.vgvina_users;
DROP POLICY IF EXISTS "vgvina_users_update_admin_or_self" ON public.vgvina_users;
DROP POLICY IF EXISTS "vgvina_users_delete_admin" ON public.vgvina_users;

DROP POLICY IF EXISTS "vgvina_roles_select_active" ON public.vgvina_roles;
DROP POLICY IF EXISTS "vgvina_roles_write_admin" ON public.vgvina_roles;
DROP POLICY IF EXISTS "vgvina_permissions_select_active" ON public.vgvina_permissions;
DROP POLICY IF EXISTS "vgvina_permissions_write_admin" ON public.vgvina_permissions;
DROP POLICY IF EXISTS "vgvina_role_permissions_select_active" ON public.vgvina_role_permissions;
DROP POLICY IF EXISTS "vgvina_role_permissions_write_admin" ON public.vgvina_role_permissions;

DROP POLICY IF EXISTS "vgvina_audit_logs_select_active" ON public.vgvina_audit_logs;
DROP POLICY IF EXISTS "vgvina_audit_logs_insert_active" ON public.vgvina_audit_logs;
DROP POLICY IF EXISTS "vgvina_audit_logs_admin_modify" ON public.vgvina_audit_logs;

DROP POLICY IF EXISTS "vgvina_accounts_active" ON public.vgvina_accounts;
DROP POLICY IF EXISTS "vgvina_debt_assignees_active" ON public.vgvina_debt_assignees;
DROP POLICY IF EXISTS "vgvina_debt_transactions_active" ON public.vgvina_debt_transactions;
DROP POLICY IF EXISTS "vgvina_facilities_active" ON public.vgvina_facilities;
DROP POLICY IF EXISTS "vgvina_financial_transactions_active" ON public.vgvina_financial_transactions;
DROP POLICY IF EXISTS "vgvina_internal_transfer_assignees_active" ON public.vgvina_internal_transfer_assignees;
DROP POLICY IF EXISTS "vgvina_internal_transfer_items_active" ON public.vgvina_internal_transfer_items;
DROP POLICY IF EXISTS "vgvina_internal_transfers_active" ON public.vgvina_internal_transfers;
DROP POLICY IF EXISTS "vgvina_inventory_active" ON public.vgvina_inventory;
DROP POLICY IF EXISTS "vgvina_partner_facilities_active" ON public.vgvina_partner_facilities;
DROP POLICY IF EXISTS "vgvina_partner_transfers_active" ON public.vgvina_partner_transfers;
DROP POLICY IF EXISTS "vgvina_partner_users_active" ON public.vgvina_partner_users;
DROP POLICY IF EXISTS "vgvina_partners_active" ON public.vgvina_partners;
DROP POLICY IF EXISTS "vgvina_product_categories_active" ON public.vgvina_product_categories;
DROP POLICY IF EXISTS "vgvina_products_active" ON public.vgvina_products;
DROP POLICY IF EXISTS "vgvina_purchase_order_assignees_active" ON public.vgvina_purchase_order_assignees;
DROP POLICY IF EXISTS "vgvina_purchase_order_items_active" ON public.vgvina_purchase_order_items;
DROP POLICY IF EXISTS "vgvina_purchase_orders_active" ON public.vgvina_purchase_orders;
DROP POLICY IF EXISTS "vgvina_return_assignees_active" ON public.vgvina_return_assignees;
DROP POLICY IF EXISTS "vgvina_return_voucher_items_active" ON public.vgvina_return_voucher_items;
DROP POLICY IF EXISTS "vgvina_return_vouchers_active" ON public.vgvina_return_vouchers;
DROP POLICY IF EXISTS "vgvina_sales_order_assignees_active" ON public.vgvina_sales_order_assignees;
DROP POLICY IF EXISTS "vgvina_sales_order_items_active" ON public.vgvina_sales_order_items;
DROP POLICY IF EXISTS "vgvina_sales_orders_active" ON public.vgvina_sales_orders;
DROP POLICY IF EXISTS "vgvina_scrapping_assignees_active" ON public.vgvina_scrapping_assignees;
DROP POLICY IF EXISTS "vgvina_scrapping_voucher_items_active" ON public.vgvina_scrapping_voucher_items;
DROP POLICY IF EXISTS "vgvina_scrapping_vouchers_active" ON public.vgvina_scrapping_vouchers;
DROP POLICY IF EXISTS "vgvina_transaction_assignees_active" ON public.vgvina_transaction_assignees;
DROP POLICY IF EXISTS "vgvina_transaction_categories_active" ON public.vgvina_transaction_categories;
DROP POLICY IF EXISTS "vgvina_user_facilities_active" ON public.vgvina_user_facilities;

DROP FUNCTION IF EXISTS public.is_active_vgvina_admin();
DROP FUNCTION IF EXISTS public.is_active_vgvina_user();
DROP FUNCTION IF EXISTS public.current_auth_email();

-- 3. Disable RLS on the 8 active tables + 7 backup tables that originally had rowsecurity = f
ALTER TABLE public.vgvina_accounts DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_audit_logs DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_partner_transfers DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_product_categories DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_purchase_order_items DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_sales_order_items DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_transaction_categories DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_user_facilities DISABLE ROW LEVEL SECURITY;

ALTER TABLE public.vgvina_internal_transfer_items_backup_pre_inventory_split DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_internal_transfers_backup_pre_inventory_split DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_products_backup_pre_inventory_split DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_purchase_order_items_backup_pre_inventory_split DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_return_voucher_items_backup_pre_inventory_split DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_sales_order_items_backup_pre_inventory_split DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.vgvina_scrapping_voucher_items_backup_pre_inventory_split DISABLE ROW LEVEL SECURITY;

-- 4. Recreate the exact 36 original policies
CREATE POLICY "Public Access" ON public.vgvina_debt_assignees FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_debt_transactions FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_facilities FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_financial_transactions FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_internal_transfer_assignees FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_internal_transfer_items FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_internal_transfers FOR ALL TO public USING (true);
CREATE POLICY "vgvina_inventory_all" ON public.vgvina_inventory FOR ALL TO public USING (true) WITH CHECK (true);
CREATE POLICY "Public Access" ON public.vgvina_partner_facilities FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_partner_users FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_partners FOR ALL TO public USING (true);
CREATE POLICY "Public Access Permissions" ON public.vgvina_permissions FOR ALL TO public USING (true) WITH CHECK (true);
CREATE POLICY "Public Access" ON public.vgvina_product_categories FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_products FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_purchase_order_assignees FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_purchase_order_items FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_purchase_orders FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_return_assignees FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_return_voucher_items FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_return_vouchers FOR ALL TO public USING (true);
CREATE POLICY "Public Access Role Permissions" ON public.vgvina_role_permissions FOR ALL TO public USING (true) WITH CHECK (true);
CREATE POLICY "Public Access Roles" ON public.vgvina_roles FOR ALL TO public USING (true) WITH CHECK (true);
CREATE POLICY "Enable read access for all authenticated users" ON public.vgvina_roles FOR SELECT TO authenticated USING (true);
CREATE POLICY "Public Access" ON public.vgvina_sales_order_assignees FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_sales_order_items FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_sales_orders FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_scrapping_assignees FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_scrapping_voucher_items FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_scrapping_vouchers FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON public.vgvina_transaction_assignees FOR ALL TO public USING (true);
DROP POLICY IF EXISTS "Public Access" ON public.vgvina_transaction_categories;
CREATE POLICY "Public Access" ON public.vgvina_transaction_categories FOR ALL TO public USING (true);

CREATE POLICY "Enable insert access for anon" ON public.vgvina_users FOR INSERT TO anon WITH CHECK (true);
CREATE POLICY "Enable read access for anon" ON public.vgvina_users FOR SELECT TO anon USING (true);
CREATE POLICY "Public Access" ON public.vgvina_users FOR ALL TO public USING (true);
CREATE POLICY "Public Insert User" ON public.vgvina_users FOR INSERT TO public WITH CHECK (true);
CREATE POLICY "Public Read Access" ON public.vgvina_users FOR SELECT TO public USING (true);

COMMIT;
