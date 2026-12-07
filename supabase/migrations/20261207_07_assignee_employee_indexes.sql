-- Migration 07: Add B-Tree indexes on employee_id for all *_assignees junction tables
-- across both public and hkd schemas to eliminate Sequential Scans when filtering by employee.
-- Pure read-optimization; zero changes to table data, triggers, constraints, or RLS policies.

CREATE INDEX IF NOT EXISTS idx_public_so_assignees_employee_id
  ON public.vgvina_sales_order_assignees (employee_id);

CREATE INDEX IF NOT EXISTS idx_public_po_assignees_employee_id
  ON public.vgvina_purchase_order_assignees (employee_id);

CREATE INDEX IF NOT EXISTS idx_public_txn_assignees_employee_id
  ON public.vgvina_transaction_assignees (employee_id);

CREATE INDEX IF NOT EXISTS idx_public_debt_assignees_employee_id
  ON public.vgvina_debt_assignees (employee_id);

CREATE INDEX IF NOT EXISTS idx_public_transfer_assignees_employee_id
  ON public.vgvina_internal_transfer_assignees (employee_id);

CREATE INDEX IF NOT EXISTS idx_public_scrapping_assignees_employee_id
  ON public.vgvina_scrapping_assignees (employee_id);

CREATE INDEX IF NOT EXISTS idx_public_return_assignees_employee_id
  ON public.vgvina_return_assignees (employee_id);

CREATE INDEX IF NOT EXISTS idx_hkd_so_assignees_employee_id
  ON hkd.vgvina_sales_order_assignees (employee_id);

CREATE INDEX IF NOT EXISTS idx_hkd_po_assignees_employee_id
  ON hkd.vgvina_purchase_order_assignees (employee_id);

CREATE INDEX IF NOT EXISTS idx_hkd_txn_assignees_employee_id
  ON hkd.vgvina_transaction_assignees (employee_id);

CREATE INDEX IF NOT EXISTS idx_hkd_debt_assignees_employee_id
  ON hkd.vgvina_debt_assignees (employee_id);

CREATE INDEX IF NOT EXISTS idx_hkd_transfer_assignees_employee_id
  ON hkd.vgvina_internal_transfer_assignees (employee_id);

CREATE INDEX IF NOT EXISTS idx_hkd_scrapping_assignees_employee_id
  ON hkd.vgvina_scrapping_assignees (employee_id);

CREATE INDEX IF NOT EXISTS idx_hkd_return_assignees_employee_id
  ON hkd.vgvina_return_assignees (employee_id);
