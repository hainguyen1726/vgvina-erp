-- =============================================================================
-- ROLLBACK 01: Remove indexes, adjust_account_balance RPC and account FK
-- =============================================================================

BEGIN;

ALTER TABLE IF EXISTS public.vgvina_financial_transactions
    DROP CONSTRAINT IF EXISTS vgvina_financial_transactions_account_id_fkey;

DROP FUNCTION IF EXISTS public.adjust_account_balance(UUID, NUMERIC);

DROP INDEX IF EXISTS public.idx_sales_orders_order_date;
DROP INDEX IF EXISTS public.idx_sales_orders_customer_id;
DROP INDEX IF EXISTS public.idx_sales_orders_facility_status;
DROP INDEX IF EXISTS public.idx_sales_order_items_order_id;
DROP INDEX IF EXISTS public.idx_sales_order_items_product_id;

DROP INDEX IF EXISTS public.idx_purchase_orders_order_date;
DROP INDEX IF EXISTS public.idx_purchase_orders_supplier_id;
DROP INDEX IF EXISTS public.idx_purchase_orders_facility_status;
DROP INDEX IF EXISTS public.idx_purchase_order_items_order_id;
DROP INDEX IF EXISTS public.idx_purchase_order_items_product_id;

DROP INDEX IF EXISTS public.idx_fin_txns_date;
DROP INDEX IF EXISTS public.idx_fin_txns_account_id;
DROP INDEX IF EXISTS public.idx_fin_txns_partner_id;
DROP INDEX IF EXISTS public.idx_fin_txns_facility_id;
DROP INDEX IF EXISTS public.idx_fin_txns_related_order;

DROP INDEX IF EXISTS public.idx_debt_txns_partner_status;
DROP INDEX IF EXISTS public.idx_debt_txns_facility_id;
DROP INDEX IF EXISTS public.idx_debt_txns_related_order;

DROP INDEX IF EXISTS public.idx_audit_logs_created_at;
DROP INDEX IF EXISTS public.idx_audit_logs_table_record;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'hkd') THEN
        EXECUTE 'ALTER TABLE IF EXISTS hkd.vgvina_financial_transactions DROP CONSTRAINT IF EXISTS vgvina_financial_transactions_account_id_fkey';
        EXECUTE 'DROP FUNCTION IF EXISTS hkd.adjust_account_balance(UUID, NUMERIC)';

        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_sales_orders_order_date';
        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_sales_orders_customer_id';
        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_sales_orders_facility_status';
        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_sales_order_items_order_id';
        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_sales_order_items_product_id';

        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_purchase_orders_order_date';
        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_purchase_orders_supplier_id';
        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_purchase_orders_facility_status';
        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_purchase_order_items_order_id';
        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_purchase_order_items_product_id';

        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_fin_txns_date';
        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_fin_txns_account_id';
        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_fin_txns_partner_id';
        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_fin_txns_facility_id';
        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_fin_txns_related_order';

        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_debt_txns_partner_status';
        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_debt_txns_facility_id';
        EXECUTE 'DROP INDEX IF EXISTS hkd.idx_hkd_debt_txns_related_order';
    END IF;
END $$;

COMMIT;
