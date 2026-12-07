-- =============================================================================
-- MIGRATION 01: Performance Indexes, Atomic Account Balance RPC & Account FK
-- Target schemas: public, hkd (if exists)
-- Safe & Idempotent: uses IF NOT EXISTS / OR REPLACE, does NOT modify row data.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. PUBLIC SCHEMA
-- -----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_sales_orders_order_date ON public.vgvina_sales_orders (order_date DESC);
CREATE INDEX IF NOT EXISTS idx_sales_orders_customer_id ON public.vgvina_sales_orders (customer_id);
CREATE INDEX IF NOT EXISTS idx_sales_orders_facility_status ON public.vgvina_sales_orders (facility_id, status);
CREATE INDEX IF NOT EXISTS idx_sales_order_items_order_id ON public.vgvina_sales_order_items (order_id);
CREATE INDEX IF NOT EXISTS idx_sales_order_items_product_id ON public.vgvina_sales_order_items (product_id);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_order_date ON public.vgvina_purchase_orders (order_date DESC);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_supplier_id ON public.vgvina_purchase_orders (supplier_id);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_facility_status ON public.vgvina_purchase_orders (facility_id, status);
CREATE INDEX IF NOT EXISTS idx_purchase_order_items_order_id ON public.vgvina_purchase_order_items (order_id);
CREATE INDEX IF NOT EXISTS idx_purchase_order_items_product_id ON public.vgvina_purchase_order_items (product_id);

CREATE INDEX IF NOT EXISTS idx_fin_txns_date ON public.vgvina_financial_transactions (transaction_date DESC);
CREATE INDEX IF NOT EXISTS idx_fin_txns_account_id ON public.vgvina_financial_transactions (account_id);
CREATE INDEX IF NOT EXISTS idx_fin_txns_partner_id ON public.vgvina_financial_transactions (partner_id);
CREATE INDEX IF NOT EXISTS idx_fin_txns_facility_id ON public.vgvina_financial_transactions (facility_id);
CREATE INDEX IF NOT EXISTS idx_fin_txns_related_order ON public.vgvina_financial_transactions (related_order_id, related_order_type);

CREATE INDEX IF NOT EXISTS idx_debt_txns_partner_status ON public.vgvina_debt_transactions (partner_id, status);
CREATE INDEX IF NOT EXISTS idx_debt_txns_facility_id ON public.vgvina_debt_transactions (facility_id);
CREATE INDEX IF NOT EXISTS idx_debt_txns_related_order ON public.vgvina_debt_transactions (related_order_id);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON public.vgvina_audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_table_record ON public.vgvina_audit_logs (table_name, record_id);

CREATE OR REPLACE FUNCTION public.adjust_account_balance(
    p_account_id UUID,
    p_delta NUMERIC
)
RETURNS NUMERIC
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_new_balance NUMERIC;
BEGIN
    IF p_account_id IS NULL THEN
        RETURN NULL;
    END IF;

    UPDATE public.vgvina_accounts
    SET balance = COALESCE(balance, 0) + COALESCE(p_delta, 0)
    WHERE id = p_account_id
    RETURNING balance INTO v_new_balance;

    RETURN v_new_balance;
END;
$$;

GRANT EXECUTE ON FUNCTION public.adjust_account_balance(UUID, NUMERIC) TO anon, authenticated, service_role;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE contype = 'f'
          AND conrelid = 'public.vgvina_financial_transactions'::regclass
          AND confrelid = 'public.vgvina_accounts'::regclass
    ) THEN
        ALTER TABLE public.vgvina_financial_transactions
            ADD CONSTRAINT vgvina_financial_transactions_account_id_fkey
            FOREIGN KEY (account_id) REFERENCES public.vgvina_accounts(id) ON DELETE RESTRICT;
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. HKD SCHEMA (if exists)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'hkd') THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_sales_orders_order_date ON hkd.vgvina_sales_orders (order_date DESC)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_sales_orders_customer_id ON hkd.vgvina_sales_orders (customer_id)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_sales_orders_facility_status ON hkd.vgvina_sales_orders (facility_id, status)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_sales_order_items_order_id ON hkd.vgvina_sales_order_items (order_id)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_sales_order_items_product_id ON hkd.vgvina_sales_order_items (product_id)';

        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_purchase_orders_order_date ON hkd.vgvina_purchase_orders (order_date DESC)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_purchase_orders_supplier_id ON hkd.vgvina_purchase_orders (supplier_id)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_purchase_orders_facility_status ON hkd.vgvina_purchase_orders (facility_id, status)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_purchase_order_items_order_id ON hkd.vgvina_purchase_order_items (order_id)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_purchase_order_items_product_id ON hkd.vgvina_purchase_order_items (product_id)';

        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_fin_txns_date ON hkd.vgvina_financial_transactions (transaction_date DESC)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_fin_txns_account_id ON hkd.vgvina_financial_transactions (account_id)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_fin_txns_partner_id ON hkd.vgvina_financial_transactions (partner_id)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_fin_txns_facility_id ON hkd.vgvina_financial_transactions (facility_id)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_fin_txns_related_order ON hkd.vgvina_financial_transactions (related_order_id, related_order_type)';

        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_debt_txns_partner_status ON hkd.vgvina_debt_transactions (partner_id, status)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_debt_txns_facility_id ON hkd.vgvina_debt_transactions (facility_id)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_hkd_debt_txns_related_order ON hkd.vgvina_debt_transactions (related_order_id)';

        EXECUTE $fn$
            CREATE OR REPLACE FUNCTION hkd.adjust_account_balance(
                p_account_id UUID,
                p_delta NUMERIC
            )
            RETURNS NUMERIC
            LANGUAGE plpgsql
            SECURITY DEFINER
            SET search_path = hkd
            AS $body$
            DECLARE
                v_new_balance NUMERIC;
            BEGIN
                IF p_account_id IS NULL THEN
                    RETURN NULL;
                END IF;

                UPDATE hkd.vgvina_accounts
                SET balance = COALESCE(balance, 0) + COALESCE(p_delta, 0)
                WHERE id = p_account_id
                RETURNING balance INTO v_new_balance;

                RETURN v_new_balance;
            END;
            $body$;
        $fn$;

        EXECUTE 'GRANT EXECUTE ON FUNCTION hkd.adjust_account_balance(UUID, NUMERIC) TO anon, authenticated, service_role';

        IF NOT EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE contype = 'f'
              AND conrelid = 'hkd.vgvina_financial_transactions'::regclass
              AND confrelid = 'hkd.vgvina_accounts'::regclass
        ) THEN
            EXECUTE 'ALTER TABLE hkd.vgvina_financial_transactions ADD CONSTRAINT vgvina_financial_transactions_account_id_fkey FOREIGN KEY (account_id) REFERENCES hkd.vgvina_accounts(id) ON DELETE RESTRICT';
        END IF;
    END IF;
END $$;

COMMIT;
