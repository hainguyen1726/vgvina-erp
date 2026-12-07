-- =============================================================================
-- Rollback for Migration 08 (Round 6)
-- =============================================================================

BEGIN;

DROP TRIGGER IF EXISTS trg_revoke_hkd_sessions_on_status_change ON hkd.vgvina_users;
DROP FUNCTION IF EXISTS hkd.revoke_hkd_sessions_on_status_change();

DROP INDEX IF EXISTS public.idx_pub_internal_transfer_items_transfer_id;
DROP INDEX IF EXISTS public.idx_pub_internal_transfer_items_product_id;
DROP INDEX IF EXISTS public.idx_pub_return_voucher_items_return_id;
DROP INDEX IF EXISTS public.idx_pub_return_voucher_items_product_id;
DROP INDEX IF EXISTS public.idx_pub_scrapping_voucher_items_scrapping_id;
DROP INDEX IF EXISTS public.idx_pub_scrapping_voucher_items_product_id;
DROP INDEX IF EXISTS public.idx_pub_partner_transfers_partner_id;
DROP INDEX IF EXISTS public.idx_pub_sales_orders_assigned_user_id;
DROP INDEX IF EXISTS public.idx_pub_purchase_orders_assigned_user_id;
DROP INDEX IF EXISTS public.idx_pub_fin_txns_category_id;
DROP INDEX IF EXISTS public.idx_pub_fin_txns_employee_id;
DROP INDEX IF EXISTS public.idx_pub_debt_txns_assigned_user_id;

DROP INDEX IF EXISTS hkd.idx_hkd_internal_transfer_items_transfer_id;
DROP INDEX IF EXISTS hkd.idx_hkd_internal_transfer_items_product_id;
DROP INDEX IF EXISTS hkd.idx_hkd_return_voucher_items_return_id;
DROP INDEX IF EXISTS hkd.idx_hkd_return_voucher_items_product_id;
DROP INDEX IF EXISTS hkd.idx_hkd_scrapping_voucher_items_scrapping_id;
DROP INDEX IF EXISTS hkd.idx_hkd_scrapping_voucher_items_product_id;
DROP INDEX IF EXISTS hkd.idx_hkd_partner_transfers_partner_id;
DROP INDEX IF EXISTS hkd.idx_hkd_sales_orders_assigned_user_id;
DROP INDEX IF EXISTS hkd.idx_hkd_purchase_orders_assigned_user_id;
DROP INDEX IF EXISTS hkd.idx_hkd_fin_txns_category_id;
DROP INDEX IF EXISTS hkd.idx_hkd_fin_txns_employee_id;
DROP INDEX IF EXISTS hkd.idx_hkd_debt_txns_assigned_user_id;

ALTER TABLE public.vgvina_sales_orders DROP COLUMN IF EXISTS discount;
ALTER TABLE public.vgvina_purchase_orders DROP COLUMN IF EXISTS discount;
ALTER TABLE hkd.vgvina_sales_orders DROP COLUMN IF EXISTS discount;
ALTER TABLE hkd.vgvina_purchase_orders DROP COLUMN IF EXISTS discount;

ALTER TABLE public.vgvina_accounts DROP COLUMN IF EXISTS initial_balance;
ALTER TABLE hkd.vgvina_accounts DROP COLUMN IF EXISTS initial_balance;

NOTIFY pgrst, 'reload schema';

COMMIT;
