-- =============================================================================
-- MIGRATION 05: Fix Duplicate Foreign Key on vgvina_financial_transactions
--               (Resolves PostgREST HTTP 300 PGRST201 on Dashboard/Transactions/Debts)
--               & Harden Admin User Creation / Password Reset RPCs
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Drop duplicate FK constraint added by 20261206_01 (keep fk_financial_transactions_accounts)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.vgvina_financial_transactions'::regclass
          AND conname = 'fk_financial_transactions_accounts'
    ) THEN
        ALTER TABLE public.vgvina_financial_transactions
            DROP CONSTRAINT IF EXISTS vgvina_financial_transactions_account_id_fkey;
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'hkd') THEN
        IF EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid = 'hkd.vgvina_financial_transactions'::regclass
              AND conname = 'fk_financial_transactions_accounts'
        ) THEN
            ALTER TABLE hkd.vgvina_financial_transactions
                DROP CONSTRAINT IF EXISTS vgvina_financial_transactions_account_id_fkey;
        END IF;
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Harden public.admin_create_user & public.admin_reset_password_via_email
--    (case-insensitive email, require active status + RBAC is_admin OR legacy admin)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_create_user(
  email text,
  password text,
  user_id bigint,
  full_name text DEFAULT ''::text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions'
AS $function$
DECLARE
  new_auth_id UUID := gen_random_uuid();
  current_executor_email TEXT;
  proj_instance_id UUID;
BEGIN
  IF current_setting('role', true) <> 'service_role' THEN
    SELECT u.email, u.instance_id
    INTO current_executor_email, proj_instance_id
    FROM auth.users u WHERE u.id = auth.uid();

    IF NOT public.is_active_vgvina_admin() THEN
      RAISE EXCEPTION 'Access denied. Executor % is not an active admin.', COALESCE(current_executor_email, 'anonymous');
    END IF;
  END IF;

  IF proj_instance_id IS NULL THEN
    SELECT instance_id INTO proj_instance_id FROM auth.users LIMIT 1;
  END IF;

  IF EXISTS (SELECT 1 FROM auth.users u WHERE lower(u.email) = lower(btrim(admin_create_user.email))) THEN
    RETURN;
  END IF;

  INSERT INTO auth.users (
    instance_id, id, aud, role, email, encrypted_password,
    email_confirmed_at, invited_at, confirmation_token, confirmation_sent_at,
    recovery_token, recovery_sent_at, email_change_token_new, email_change,
    raw_app_meta_data, raw_user_meta_data, is_super_admin,
    created_at, updated_at, last_sign_in_at
  )
  VALUES (
    proj_instance_id, new_auth_id, 'authenticated', 'authenticated',
    btrim(admin_create_user.email), extensions.crypt(admin_create_user.password, extensions.gen_salt('bf')),
    now(), now(), '', now(), '', now(), '', '',
    jsonb_build_object('provider', 'email', 'providers', array['email']),
    jsonb_build_object('full_name', COALESCE(admin_create_user.full_name, ''), 'user_id', admin_create_user.user_id),
    false, now(), now(), now()
  );

  INSERT INTO auth.identities (
    id, user_id, identity_data, provider, provider_id,
    last_sign_in_at, created_at, updated_at
  )
  VALUES (
    new_auth_id, new_auth_id,
    jsonb_build_object('sub', new_auth_id, 'email', btrim(admin_create_user.email)),
    'email', btrim(admin_create_user.email),
    now(), now(), now()
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_create_user(text, text, bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_create_user(text, text, bigint, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_reset_password_via_email(
  target_email text,
  new_password text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions'
AS $function$
DECLARE
  target_auth_id UUID;
BEGIN
  IF current_setting('role', true) <> 'service_role' THEN
    IF NOT public.is_active_vgvina_admin() THEN
      RAISE EXCEPTION 'Access denied. Only active administrators may reset passwords.';
    END IF;
  END IF;

  IF new_password IS NULL OR length(new_password) < 6 THEN
    RAISE EXCEPTION 'Mật khẩu mới phải có ít nhất 6 ký tự.';
  END IF;

  SELECT id INTO target_auth_id
  FROM auth.users
  WHERE lower(email) = lower(btrim(target_email))
  LIMIT 1;

  IF target_auth_id IS NULL THEN
    RAISE EXCEPTION 'User not found in Auth system.';
  END IF;

  UPDATE auth.users
  SET encrypted_password = extensions.crypt(new_password, extensions.gen_salt('bf')),
      updated_at = now()
  WHERE id = target_auth_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_reset_password_via_email(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_reset_password_via_email(text, text) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
