-- Rollback 07: Drop employee_id B-Tree indexes on *_assignees tables

DROP INDEX IF EXISTS public.idx_public_so_assignees_employee_id;
DROP INDEX IF EXISTS public.idx_public_po_assignees_employee_id;
DROP INDEX IF EXISTS public.idx_public_txn_assignees_employee_id;
DROP INDEX IF EXISTS public.idx_public_debt_assignees_employee_id;
DROP INDEX IF EXISTS public.idx_public_transfer_assignees_employee_id;
DROP INDEX IF EXISTS public.idx_public_scrapping_assignees_employee_id;
DROP INDEX IF EXISTS public.idx_public_return_assignees_employee_id;

DROP INDEX IF EXISTS hkd.idx_hkd_so_assignees_employee_id;
DROP INDEX IF EXISTS hkd.idx_hkd_po_assignees_employee_id;
DROP INDEX IF EXISTS hkd.idx_hkd_txn_assignees_employee_id;
DROP INDEX IF EXISTS hkd.idx_hkd_debt_assignees_employee_id;
DROP INDEX IF EXISTS hkd.idx_hkd_transfer_assignees_employee_id;
DROP INDEX IF EXISTS hkd.idx_hkd_scrapping_assignees_employee_id;
DROP INDEX IF EXISTS hkd.idx_hkd_return_assignees_employee_id;
