-- =============================================================================
-- ROLLBACK 06: Restore Original RLS State & 36 Policies on hkd.vgvina_*
-- =============================================================================

BEGIN;

DROP TRIGGER IF EXISTS trg_prevent_hkd_user_privilege_escalation ON hkd.vgvina_users;
DROP FUNCTION IF EXISTS hkd.prevent_hkd_user_privilege_escalation();

DROP POLICY IF EXISTS "hkd_users_select_session" ON hkd.vgvina_users;
DROP POLICY IF EXISTS "hkd_users_insert_admin" ON hkd.vgvina_users;
DROP POLICY IF EXISTS "hkd_users_update_admin_or_self" ON hkd.vgvina_users;
DROP POLICY IF EXISTS "hkd_users_delete_admin" ON hkd.vgvina_users;

DROP POLICY IF EXISTS "hkd_roles_select_active" ON hkd.vgvina_roles;
DROP POLICY IF EXISTS "hkd_roles_write_admin" ON hkd.vgvina_roles;
DROP POLICY IF EXISTS "hkd_permissions_select_active" ON hkd.vgvina_permissions;
DROP POLICY IF EXISTS "hkd_permissions_write_admin" ON hkd.vgvina_permissions;
DROP POLICY IF EXISTS "hkd_role_permissions_select_active" ON hkd.vgvina_role_permissions;
DROP POLICY IF EXISTS "hkd_role_permissions_write_admin" ON hkd.vgvina_role_permissions;

DROP POLICY IF EXISTS "hkd_audit_logs_select_active" ON hkd.vgvina_audit_logs;
DROP POLICY IF EXISTS "hkd_audit_logs_insert_active" ON hkd.vgvina_audit_logs;
DROP POLICY IF EXISTS "hkd_audit_logs_admin_modify" ON hkd.vgvina_audit_logs;

DROP POLICY IF EXISTS "hkd_accounts_active" ON hkd.vgvina_accounts;
DROP POLICY IF EXISTS "hkd_debt_assignees_active" ON hkd.vgvina_debt_assignees;
DROP POLICY IF EXISTS "hkd_debt_transactions_active" ON hkd.vgvina_debt_transactions;
DROP POLICY IF EXISTS "hkd_facilities_active" ON hkd.vgvina_facilities;
DROP POLICY IF EXISTS "hkd_financial_transactions_active" ON hkd.vgvina_financial_transactions;
DROP POLICY IF EXISTS "hkd_internal_transfer_assignees_active" ON hkd.vgvina_internal_transfer_assignees;
DROP POLICY IF EXISTS "hkd_internal_transfer_items_active" ON hkd.vgvina_internal_transfer_items;
DROP POLICY IF EXISTS "hkd_internal_transfers_active" ON hkd.vgvina_internal_transfers;
DROP POLICY IF EXISTS "hkd_inventory_active" ON hkd.vgvina_inventory;
DROP POLICY IF EXISTS "hkd_partner_facilities_active" ON hkd.vgvina_partner_facilities;
DROP POLICY IF EXISTS "hkd_partner_transfers_active" ON hkd.vgvina_partner_transfers;
DROP POLICY IF EXISTS "hkd_partner_users_active" ON hkd.vgvina_partner_users;
DROP POLICY IF EXISTS "hkd_partners_active" ON hkd.vgvina_partners;
DROP POLICY IF EXISTS "hkd_product_categories_active" ON hkd.vgvina_product_categories;
DROP POLICY IF EXISTS "hkd_products_active" ON hkd.vgvina_products;
DROP POLICY IF EXISTS "hkd_purchase_order_assignees_active" ON hkd.vgvina_purchase_order_assignees;
DROP POLICY IF EXISTS "hkd_purchase_order_items_active" ON hkd.vgvina_purchase_order_items;
DROP POLICY IF EXISTS "hkd_purchase_orders_active" ON hkd.vgvina_purchase_orders;
DROP POLICY IF EXISTS "hkd_return_assignees_active" ON hkd.vgvina_return_assignees;
DROP POLICY IF EXISTS "hkd_return_voucher_items_active" ON hkd.vgvina_return_voucher_items;
DROP POLICY IF EXISTS "hkd_return_vouchers_active" ON hkd.vgvina_return_vouchers;
DROP POLICY IF EXISTS "hkd_sales_order_assignees_active" ON hkd.vgvina_sales_order_assignees;
DROP POLICY IF EXISTS "hkd_sales_order_items_active" ON hkd.vgvina_sales_order_items;
DROP POLICY IF EXISTS "hkd_sales_orders_active" ON hkd.vgvina_sales_orders;
DROP POLICY IF EXISTS "hkd_scrapping_assignees_active" ON hkd.vgvina_scrapping_assignees;
DROP POLICY IF EXISTS "hkd_scrapping_voucher_items_active" ON hkd.vgvina_scrapping_voucher_items;
DROP POLICY IF EXISTS "hkd_scrapping_vouchers_active" ON hkd.vgvina_scrapping_vouchers;
DROP POLICY IF EXISTS "hkd_transaction_assignees_active" ON hkd.vgvina_transaction_assignees;
DROP POLICY IF EXISTS "hkd_transaction_categories_active" ON hkd.vgvina_transaction_categories;
DROP POLICY IF EXISTS "hkd_user_facilities_active" ON hkd.vgvina_user_facilities;

DROP FUNCTION IF EXISTS hkd.is_active_hkd_admin();
DROP FUNCTION IF EXISTS hkd.is_active_hkd_user();
DROP FUNCTION IF EXISTS hkd.current_hkd_user_id();
DROP FUNCTION IF EXISTS hkd.current_hkd_token();

ALTER TABLE hkd.vgvina_accounts DISABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_audit_logs DISABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_partner_transfers DISABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_product_categories DISABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_purchase_order_items DISABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_sales_order_items DISABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_transaction_categories DISABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_user_facilities DISABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_sessions DISABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_user_credentials DISABLE ROW LEVEL SECURITY;

ALTER TABLE hkd.vgvina_internal_transfer_items_backup_pre_inventory_split DISABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_internal_transfers_backup_pre_inventory_split DISABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_products_backup_pre_inventory_split DISABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_purchase_order_items_backup_pre_inventory_split DISABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_return_voucher_items_backup_pre_inventory_split DISABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_sales_order_items_backup_pre_inventory_split DISABLE ROW LEVEL SECURITY;
ALTER TABLE hkd.vgvina_scrapping_voucher_items_backup_pre_inventory_split DISABLE ROW LEVEL SECURITY;

CREATE POLICY "Public Access" ON hkd.vgvina_debt_assignees FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_debt_transactions FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_facilities FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_financial_transactions FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_internal_transfer_assignees FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_internal_transfer_items FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_internal_transfers FOR ALL TO public USING (true);
CREATE POLICY "vgvina_inventory_all" ON hkd.vgvina_inventory FOR ALL TO public USING (true) WITH CHECK (true);
CREATE POLICY "Public Access" ON hkd.vgvina_partner_facilities FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_partner_users FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_partners FOR ALL TO public USING (true);
CREATE POLICY "Public Access Permissions" ON hkd.vgvina_permissions FOR ALL TO public USING (true) WITH CHECK (true);
CREATE POLICY "Public Access" ON hkd.vgvina_product_categories FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_products FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_purchase_order_assignees FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_purchase_order_items FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_purchase_orders FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_return_assignees FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_return_voucher_items FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_return_vouchers FOR ALL TO public USING (true);
CREATE POLICY "Public Access Role Permissions" ON hkd.vgvina_role_permissions FOR ALL TO public USING (true) WITH CHECK (true);
CREATE POLICY "Public Access Roles" ON hkd.vgvina_roles FOR ALL TO public USING (true) WITH CHECK (true);
CREATE POLICY "Enable read access for all authenticated users" ON hkd.vgvina_roles FOR SELECT TO authenticated USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_sales_order_assignees FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_sales_order_items FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_sales_orders FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_scrapping_assignees FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_scrapping_voucher_items FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_scrapping_vouchers FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_transaction_assignees FOR ALL TO public USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_transaction_categories FOR ALL TO public USING (true);

CREATE POLICY "Enable insert access for anon" ON hkd.vgvina_users FOR INSERT TO anon WITH CHECK (true);
CREATE POLICY "Enable read access for anon" ON hkd.vgvina_users FOR SELECT TO anon USING (true);
CREATE POLICY "Public Access" ON hkd.vgvina_users FOR ALL TO public USING (true);
CREATE POLICY "Public Insert User" ON hkd.vgvina_users FOR INSERT TO public WITH CHECK (true);
CREATE POLICY "Public Read Access" ON hkd.vgvina_users FOR SELECT TO public USING (true);

COMMIT;

NOTIFY pgrst, 'reload schema';
