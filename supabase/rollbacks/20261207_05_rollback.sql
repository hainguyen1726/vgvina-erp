-- =============================================================================
-- ROLLBACK 05: No-op for dropped duplicate FK (keeping single valid FK is required
--              for PostgREST embedding); restores pre-05 admin RPC bodies if needed
-- =============================================================================

BEGIN;

-- Ensure at least one valid FK exists on account_id in public and hkd
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.vgvina_financial_transactions'::regclass
          AND contype = 'f'
          AND confrelid = 'public.vgvina_accounts'::regclass
    ) THEN
        ALTER TABLE public.vgvina_financial_transactions
            ADD CONSTRAINT fk_financial_transactions_accounts
            FOREIGN KEY (account_id) REFERENCES public.vgvina_accounts(id);
    END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
